import { Router } from "express";
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { cartItems, carts, coupons, orderItems, orders, products } from "../db/schema.js";
import { HttpError } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";
import { computeCart, lockCart, restoreCartIfEmpty } from "../cart/service.js";
import { evaluateCoupon } from "../coupons/service.js";
import { cancelPendingOrder, expireStaleOrders } from "../orders/service.js";
import { createMpOrder } from "../payments/mp.js";
import { getAddress } from "../profile/routes.js";

export const checkoutRouter = Router();


// Body vacío: el cliente no manda precios, totales, cupones ni dirección.
const checkoutBody = z.object({}).strict();

function isPendingOrderConflict(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const e = cur as { code?: string; constraint?: string; message?: string; cause?: unknown };
    if (e.code === "23505" && (e.constraint === "orders_one_pending_per_user_uq" || (e.message ?? "").includes("orders_one_pending_per_user_uq"))) return true;
    cur = e.cause;
  }
  return false;
}

route(checkoutRouter, "post", "/me/checkout", "auth", limiters.checkoutIp, limiters.checkout, async (req, res) => {
  validate(checkoutBody, req.body ?? {});
  const userId = req.user!.id;
  // Una sesión admin no compra: si no, la misma credencial cambia el precio y se autoaprueba el pedido.
  if (req.user!.role === "admin") throw new HttpError(403, "Las cuentas de administración no pueden comprar");
  await expireStaleOrders();

  const address = await getAddress(userId);
  if (!address) throw new HttpError(400, "Completá tu dirección de envío en el perfil");

  const reserved = {
    lines: [] as { productId: string; quantity: number }[],
    couponId: null as string | null,
  };

  const order = await db.transaction(async (tx) => {
    // Lock por usuario (asesor + fila del carrito) y, abajo, FOR UPDATE de cada producto.
    const cartRow = await lockCart(tx, userId);
    const cart = await computeCart(tx, userId);
    if (cart.lines.length === 0) throw new HttpError(400, "El carrito está vacío");

    const ids = cart.lines.map((l) => l.productId);
    const lockedProducts = await tx
      .select({
        id: products.id,
        name: products.name,
        priceCents: products.priceCents,
        stock: products.stock,
        active: products.active,
      })
      .from(products)
      .where(inArray(products.id, ids))
      .orderBy(asc(products.id))
      .for("update");
    const byId = new Map(lockedProducts.map((p) => [p.id, p]));
    // El precio de la orden es el de la fila bloqueada, no el de un SELECT anterior.
    const lines = cart.lines.map((line) => {
      const p = byId.get(line.productId);
      if (!p || !p.active || p.stock < line.quantity) throw new HttpError(409, `Sin stock suficiente de "${line.name}"`);
      return { productId: p.id, name: p.name, quantity: line.quantity, unitPriceCents: p.priceCents };
    });
    const subtotalCents = lines.reduce((s, l) => s + l.unitPriceCents * l.quantity, 0);

    // Revalida cupón dentro de la transacción (pudo expirar entre medio) y lo bloquea.
    let discountCents = 0;
    let couponId: string | null = null;
    let couponCode: string | null = null;
    if (cart.couponRow) {
      const [locked] = await tx.select().from(coupons).where(eq(coupons.id, cart.couponRow.id)).for("update");
      const d = await evaluateCoupon(tx, locked, subtotalCents, userId);
      if (d === null || !locked) throw new HttpError(409, "El cupón ya no es válido. Revisá tu carrito.");
      // Reserva atómica del uso (anti race condition).
      const reservedCoupon = await tx
        .update(coupons)
        .set({ usedCount: sql`${coupons.usedCount} + 1` })
        .where(and(eq(coupons.id, locked.id), sql`(${coupons.maxUses} is null or ${coupons.usedCount} < ${coupons.maxUses})`))
        .returning({ id: coupons.id });
      if (reservedCoupon.length === 0) throw new HttpError(409, "El cupón ya no es válido. Revisá tu carrito.");
      discountCents = d;
      couponId = locked.id;
      couponCode = locked.code;
    }

    // Reserva de stock: UPDATE condicional, si alguna línea no alcanza => rollback.
    for (const line of lines) {
      const updated = await tx
        .update(products)
        .set({ stock: sql`${products.stock} - ${line.quantity}`, updatedAt: new Date() })
        .where(and(eq(products.id, line.productId), eq(products.active, true), gte(products.stock, line.quantity)))
        .returning({ id: products.id });
      if (updated.length === 0) throw new HttpError(409, `Sin stock suficiente de "${line.name}"`);
    }

    const totalCents = Math.max(0, subtotalCents - discountCents);
    if (totalCents < 100) throw new HttpError(400, "El total mínimo para pagar es $1");

    let created: { id: string; totalCents: number } | undefined;
    try {
      [created] = await tx
        .insert(orders)
        .values({
          userId,
          status: "pending_payment",
          subtotalCents,
          discountCents,
          totalCents,
          currency: "ARS",
          couponId,
          couponCode,
          shippingAddress: address, // snapshot
        })
        .returning({ id: orders.id, totalCents: orders.totalCents });
    } catch (err) {
      if (isPendingOrderConflict(err)) throw new HttpError(409, "Ya tenés un pedido pendiente de pago");
      throw err;
    }
    await tx.insert(orderItems).values(
      lines.map((l) => ({
        orderId: created!.id,
        productId: l.productId,
        nameSnapshot: l.name,
        unitPriceCents: l.unitPriceCents,
        quantity: l.quantity,
      })),
    );
    // El carrito se consume acá: un segundo checkout concurrente no tiene qué reservar.
    await tx.delete(cartItems).where(eq(cartItems.cartId, cartRow.id));
    await tx.update(carts).set({ couponId: null, updatedAt: new Date() }).where(eq(carts.id, cartRow.id));
    reserved.lines = lines.map((l) => ({ productId: l.productId, quantity: l.quantity }));
    reserved.couponId = couponId;
    return created!;
  });

  let mp;
  try {
    mp = await createMpOrder({ orderId: order.id, totalCents: order.totalCents });
  } catch (err) {
    // Compensación: liberar stock y cupón reservados, y devolver el carrito.
    await cancelPendingOrder(order.id);
    try {
      await restoreCartIfEmpty(userId, reserved.lines, reserved.couponId);
    } catch (restoreErr) {
      log("error", "checkout.cart_restore_failed", { requestId: req.requestId, orderId: order.id, err: restoreErr });
    }
    log("error", "checkout.mp_create_failed", { requestId: req.requestId, orderId: order.id, err });
    throw new HttpError(502, "No pudimos iniciar el pago. Probá de nuevo.");
  }
  await db.update(orders).set({ mpOrderId: mp.mpOrderId, updatedAt: new Date() }).where(eq(orders.id, order.id));
  log("info", "checkout.created", { userId, orderId: order.id, totalCents: order.totalCents });
  res.status(201).json({ orderId: order.id, checkoutUrl: mp.checkoutUrl });
});

