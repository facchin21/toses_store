import { Router } from "express";
import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config.js";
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

// Doble límite: por usuario (checkout) y por IP (checkoutIp). El segundo frena el
// ciclado de cuentas descartables (el rate-limit por cuenta se renovaba creando
// usuarios nuevos — ver hallazgo del informe sobre el bypass del rate limit).
route(checkoutRouter, "post", "/me/checkout", "auth", limiters.checkoutIp, limiters.checkout, async (req, res) => {
  validate(checkoutBody, req.body ?? {});

  // Separación de roles: una sesión de administración NO compra. Corta el camino
  // de auto-fraude (congelar precio viejo como cliente y auto-aprobar como admin).
  if (req.user!.role === "admin") throw new HttpError(403, "Las cuentas de administración no pueden realizar compras");

  // Email verificado para comprar: encarece el ciclado de cuentas descartables
  // (hay que tener una casilla real), complementando el rate-limit por IP.
  if (config.requireEmailVerification && !req.user!.emailVerified) {
    throw new HttpError(403, "Verificá tu email antes de comprar. Te enviamos un enlace al registrarte.");
  }

  const userId = req.user!.id;
  await expireStaleOrders();

  const address = await getAddress(userId);
  if (!address) throw new HttpError(400, "Completá tu dirección de envío en el perfil");

  const order = await db.transaction(async (tx) => {
    // Bloquea el carrito del usuario: serializa checkout y mutaciones del carrito.
    await tx.execute(sql`select 1 from carts where user_id = ${userId} for update`);
    const cart = await computeCart(tx, userId);
    if (cart.lines.length === 0) throw new HttpError(400, "El carrito está vacío");

    // Defensa principal contra el DoS de reserva: un solo pago pendiente por
    // usuario. Se chequea bajo el lock del carrito; el índice único parcial
    // `orders_one_pending_per_user_uq` es el respaldo atómico ante carreras.
    const [pending] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.userId, userId), eq(orders.status, "pending_payment")))
      .limit(1);
    if (pending) {
      throw new HttpError(409, "Ya tenés un pago pendiente. Completalo o esperá a que expire antes de iniciar otro.");
    }

    // Reserva de stock Y lectura de precio bajo el MISMO lock de fila (FOR UPDATE
    // implícito del UPDATE). Cierra el TOCTOU de precio: un cambio de precio de
    // admin concurrente ya no puede "colarse" entre la lectura y la escritura de
    // la orden; el precio que se congela es siempre el que está vigente al lockear.
    const items: { productId: string; name: string; unitPriceCents: number; quantity: number }[] = [];
    let subtotalCents = 0;
    for (const line of cart.lines) {
      const [locked] = await tx
        .update(products)
        .set({ stock: sql`${products.stock} - ${line.quantity}`, updatedAt: new Date() })
        .where(and(eq(products.id, line.productId), eq(products.active, true), gte(products.stock, line.quantity)))
        .returning({ priceCents: products.priceCents });
      if (!locked) throw new HttpError(409, `Sin stock suficiente de "${line.name}"`);
      subtotalCents += locked.priceCents * line.quantity;
      items.push({ productId: line.productId, name: line.name, unitPriceCents: locked.priceCents, quantity: line.quantity });
    }

    // Cupón: revalidado y reservado sobre el subtotal calculado con precios bajo lock.
    let discountCents = 0;
    let couponId: string | null = null;
    let couponCode: string | null = null;
    if (cart.couponRow) {
      const [locked] = await tx.select().from(coupons).where(eq(coupons.id, cart.couponRow.id)).for("update");
      const d = await evaluateCoupon(tx, locked, subtotalCents, userId);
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
    } catch (e) {
      // Respaldo atómico: dos checkouts que esquiven el chequeo anterior chocan
      // contra el índice único parcial. Se traduce a 409 (y la tx hace rollback,
      // liberando la reserva de stock y de cupón de esta orden).
      const code = (e as { code?: string }).code;
      const constraint = String((e as { constraint?: string }).constraint ?? "");
      if (code === "23505" && constraint.includes("one_pending")) {
        throw new HttpError(409, "Ya tenés un pago pendiente. Completalo o esperá a que expire antes de iniciar otro.");
      }
      throw e;
    }
    await tx.insert(orderItems).values(
      items.map((l) => ({
        orderId: created!.id,
        productId: l.productId,
        nameSnapshot: l.name,
        unitPriceCents: l.unitPriceCents, // snapshot del precio bajo lock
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
