import { Router } from "express";
import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { coupons, orderItems, orders, products } from "../db/schema.js";
import { HttpError } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";
import { computeCart } from "../cart/service.js";
import { evaluateCoupon } from "../coupons/service.js";
import { cancelPendingOrder, expireStaleOrders } from "../orders/service.js";
import { createMpOrder } from "../payments/mp.js";
import { getAddress } from "../profile/routes.js";

export const checkoutRouter = Router();


// Body vacío: el cliente no manda precios, totales, cupones ni dirección.
const checkoutBody = z.object({}).strict();

route(checkoutRouter, "post", "/me/checkout", "auth", limiters.checkout, async (req, res) => {
  validate(checkoutBody, req.body ?? {});
  const userId = req.user!.id;
  await expireStaleOrders();

  const address = await getAddress(userId);
  if (!address) throw new HttpError(400, "Completá tu dirección de envío en el perfil");

  const order = await db.transaction(async (tx) => {
    // Bloquea el carrito del usuario: dos checkouts simultáneos se serializan.
    await tx.execute(sql`select 1 from carts where user_id = ${userId} for update`);
    const cart = await computeCart(tx, userId);
    if (cart.lines.length === 0) throw new HttpError(400, "El carrito está vacío");

    // Revalida cupón dentro de la transacción (pudo expirar entre medio) y lo bloquea.
    let discountCents = 0;
    let couponId: string | null = null;
    let couponCode: string | null = null;
    if (cart.couponRow) {
      const [locked] = await tx.select().from(coupons).where(eq(coupons.id, cart.couponRow.id)).for("update");
      const d = await evaluateCoupon(tx, locked, cart.subtotalCents, userId);
      if (d === null || !locked) throw new HttpError(409, "El cupón ya no es válido. Revisá tu carrito.");
      // Reserva atómica del uso (anti race condition).
      const reserved = await tx
        .update(coupons)
        .set({ usedCount: sql`${coupons.usedCount} + 1` })
        .where(and(eq(coupons.id, locked.id), sql`(${coupons.maxUses} is null or ${coupons.usedCount} < ${coupons.maxUses})`))
        .returning({ id: coupons.id });
      if (reserved.length === 0) throw new HttpError(409, "El cupón ya no es válido. Revisá tu carrito.");
      discountCents = d;
      couponId = locked.id;
      couponCode = locked.code;
    }

    // Reserva de stock: UPDATE condicional, si alguna línea no alcanza => rollback.
    for (const line of cart.lines) {
      const updated = await tx
        .update(products)
        .set({ stock: sql`${products.stock} - ${line.quantity}`, updatedAt: new Date() })
        .where(and(eq(products.id, line.productId), eq(products.active, true), gte(products.stock, line.quantity)))
        .returning({ id: products.id });
      if (updated.length === 0) throw new HttpError(409, `Sin stock suficiente de "${line.name}"`);
    }

    const totalCents = Math.max(0, cart.subtotalCents - discountCents);
    if (totalCents < 100) throw new HttpError(400, "El total mínimo para pagar es $1");

    const [created] = await tx
      .insert(orders)
      .values({
        userId,
        status: "pending_payment",
        subtotalCents: cart.subtotalCents,
        discountCents,
        totalCents,
        currency: "ARS",
        couponId,
        couponCode,
        shippingAddress: address, // snapshot
      })
      .returning({ id: orders.id, totalCents: orders.totalCents });
    await tx.insert(orderItems).values(
      cart.lines.map((l) => ({
        orderId: created!.id,
        productId: l.productId,
        nameSnapshot: l.name,
        unitPriceCents: l.unitPriceCents, // snapshot del precio al momento
        quantity: l.quantity,
      })),
    );
    return created!;
  });

  let mp;
  try {
    mp = await createMpOrder({ orderId: order.id, totalCents: order.totalCents });
  } catch (err) {
    // Compensación: liberar stock y cupón reservados.
    await cancelPendingOrder(order.id);
    log("error", "checkout.mp_create_failed", { requestId: req.requestId, orderId: order.id, err });
    throw new HttpError(502, "No pudimos iniciar el pago. Probá de nuevo.");
  }
  await db.update(orders).set({ mpOrderId: mp.mpOrderId, updatedAt: new Date() }).where(eq(orders.id, order.id));
  log("info", "checkout.created", { userId, orderId: order.id, totalCents: order.totalCents });
  res.status(201).json({ orderId: order.id, checkoutUrl: mp.checkoutUrl });
});

