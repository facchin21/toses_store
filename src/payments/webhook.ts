import express, { Router } from "express";
import { eq } from "drizzle-orm";
import { InvalidWebhookSignatureError, WebhookSignatureValidator } from "mercadopago";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { paymentEvents } from "../db/schema.js";
import { log } from "../lib/log.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { MP_ORDER_ID_RE } from "./mp.js";
import { verifyAndApplyMpOrder } from "./verify.js";

export const webhookRouter = Router();

const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,100}$/;
const TOLERANCE_SECONDS = 10 * 60; // anti replay

/** Anti replay: el ts firmado no puede ser viejo. Acepta ts en ms (doc de MP) o en s. */
export function timestampFresh(xSignature: string | undefined, now = Date.now()): boolean {
  const m = /(?:^|,)\s*ts=(\d{9,14})\s*(?:,|$)/.exec(xSignature ?? "");
  if (!m) return false;
  const raw = Number(m[1]);
  const tsMs = raw > 1e12 ? raw : raw * 1000;
  return Math.abs(now - tsMs) <= TOLERANCE_SECONDS * 1000;
}

/**
 * Única ruta pública que cambia estado sin sesión. Sin CSRF: se autentica con
 * la firma x-signature (HMAC con MP_WEBHOOK_SECRET) usando el validador oficial del SDK.
 */
route(
  webhookRouter,
  "post",
  "/webhooks/mercadopago",
  "public",
  limiters.webhook,
  express.json({ limit: "16kb" }),
  async (req, res) => {
    const rawId = req.query["data.id"];
    const type = req.query["type"];
    const xRequestId = req.get("x-request-id") ?? "";

    if (typeof rawId !== "string" || !MP_ORDER_ID_RE.test(rawId.toUpperCase()) || !REQUEST_ID_RE.test(xRequestId)) {
      log("warn", "webhook.bad_request", { ip: req.ip });
      return res.status(400).json({ error: "Solicitud inválida" });
    }
    const dataId = rawId.toUpperCase();

    const xSignature = req.get("x-signature");
    try {
      WebhookSignatureValidator.validate({
        xSignature,
        xRequestId,
        // La doc de MP exige data.id en minúsculas en el manifest; el SDK 3.7.0 no lo normaliza.
        dataId: rawId.toLowerCase(),
        secret: config.MP_WEBHOOK_SECRET,
        // Sin toleranceSeconds: el SDK 3.7.0 asume ts en segundos y MP lo envía en ms.
      });
      if (!timestampFresh(xSignature)) throw new Error("TimestampOutOfTolerance");
    } catch (err) {
      const reason = err instanceof InvalidWebhookSignatureError ? err.reason : (err as Error).message;
      log("warn", "webhook.invalid_signature", { ip: req.ip, reason, dataId });
      await db.insert(paymentEvents).values({ mpRequestId: xRequestId, dataId, signatureValid: false, outcome: String(reason) });
      return res.status(401).json({ error: "No autorizado" });
    }

    // Idempotencia por x-request-id: una entrega repetida no se procesa dos veces.
    const [event] = await db
      .insert(paymentEvents)
      .values({ mpRequestId: xRequestId, dataId, signatureValid: true })
      .onConflictDoNothing()
      .returning({ id: paymentEvents.id });
    if (!event) {
      log("info", "webhook.duplicate", { dataId });
      return res.status(200).json({ ok: true });
    }

    if (type !== "order") {
      log("info", "webhook.ignored_type", { dataId });
      return res.status(200).json({ ok: true });
    }

    // Si la consulta a MP falla, se responde 500 para que MP reintente (fail closed: no se marca nada).
    const outcome = await verifyAndApplyMpOrder(dataId);

    await db.update(paymentEvents).set({ processed: true, outcome }).where(eq(paymentEvents.id, event.id));
    log("info", "webhook.processed", { dataId, outcome });
    res.status(200).json({ ok: true });
  },
);
