import { Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { orderItems, orders } from "../db/schema.js";
import { notFound } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { uuidParam } from "../lib/schemas.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";
import { verifyAndApplyMpOrder } from "../payments/verify.js";
import { expireStaleOrders } from "./service.js";

export const ordersRouter = Router();

export const orderSummaryFields = {
  id: orders.id,
  status: orders.status,
  subtotalCents: orders.subtotalCents,
  discountCents: orders.discountCents,
  totalCents: orders.totalCents,
  currency: orders.currency,
  couponCode: orders.couponCode,
  createdAt: orders.createdAt,
  paidAt: orders.paidAt,
};

/** Siempre filtrado por el user de la sesión. Orden ajena o inexistente => 404. */
async function findOwnOrder(userId: string, id: string) {
  const [o] = await db
    .select({ ...orderSummaryFields, shippingAddress: orders.shippingAddress, mpOrderId: orders.mpOrderId })
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.userId, userId)));
  return o;
}

route(ordersRouter, "get", "/me/orders", "auth", async (req, res) => {
  await expireStaleOrders();
  const rows = await db
    .select(orderSummaryFields)
    .from(orders)
    .where(eq(orders.userId, req.user!.id))
    .orderBy(desc(orders.createdAt))
    .limit(100);
  res.json({ items: rows });
});

route(ordersRouter, "get", "/me/orders/:id", "auth", async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const o = await findOwnOrder(req.user!.id, id);
  if (!o) {
    log("warn", "access.order_not_found", { userId: req.user!.id, ip: req.ip });
    throw notFound();
  }
  const items = await db
    .select({
      productId: orderItems.productId,
      name: orderItems.nameSnapshot,
      unitPriceCents: orderItems.unitPriceCents,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, o.id));
  const { mpOrderId: _m, ...pub } = o;
  res.json({ ...pub, items });
});

/**
 * La página de retorno NO cambia estado con sus query params. Este endpoint
 * (POST + CSRF) le pide al backend que consulte a MP por su cuenta, con las
 * mismas verificaciones que el webhook. Útil si el webhook se demora.
 */
route(ordersRouter, "post", "/me/orders/:id/refresh-payment", "auth", limiters.checkout, async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const o = await findOwnOrder(req.user!.id, id);
  if (!o) throw notFound();
  if (o.status === "pending_payment" && o.mpOrderId) {
    try {
      const outcome = await verifyAndApplyMpOrder(o.mpOrderId);
      log("info", "payment.reconcile", { orderId: o.id, outcome });
    } catch (err) {
      log("warn", "payment.reconcile_error", { orderId: o.id, err });
    }
  }
  const [fresh] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
  res.json({ status: fresh?.status ?? o.status });
});
