import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { log } from "../lib/log.js";

// Clave propia para CSRF derivada del secreto principal (no se reutiliza la misma clave).
const KEY = Buffer.from(hkdfSync("sha256", config.BETTER_AUTH_SECRET, "toses-store", "csrf-token-v1", 32));

/** Synchronizer token sin estado: HMAC(sessionId). Muere con la sesión (logout la borra). */
export function csrfTokenFor(sessionId: string): string {
  return createHmac("sha256", KEY).update(sessionId).digest("base64url");
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Origin (o Referer) exacto + Fetch Metadata. Aplica a todo método que cambia estado. */
export function sameOrigin(req: Request): boolean {
  const site = req.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.get("origin");
  if (origin) return origin === config.origin;
  const referer = req.get("referer");
  if (!referer) return false; // fail closed
  try {
    return new URL(referer).origin === config.origin;
  } catch {
    return false;
  }
}

export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  if (SAFE.has(req.method)) return next();
  const header = req.get("x-csrf-token") ?? "";
  const ok =
    sameOrigin(req) &&
    !!req.sessionId &&
    (() => {
      const expected = Buffer.from(csrfTokenFor(req.sessionId!));
      const got = Buffer.from(header);
      return got.length === expected.length && timingSafeEqual(got, expected);
    })();
  if (!ok) {
    log("warn", "csrf.rejected", { requestId: req.requestId, path: req.path, userId: req.user?.id, ip: req.ip });
    return res.status(403).json({ error: "Solicitud rechazada" });
  }
  next();
}
