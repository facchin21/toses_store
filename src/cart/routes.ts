import { Router } from "express";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import type { DB, Tx } from "../db/client.js";
import { cartItems, carts, coupons, products } from "../db/schema.js";
import { HttpError, notFound } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { productIdParam, quantity } from "../lib/schemas.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";
import { evaluateCoupon, normalizeCode } from "../coupons/service.js";
import { computeCart, getOrCreateCart, publicCart } from "./service.js";

export const cartRouter = Router();

// El cliente manda SOLO productId y cantidad. price/total/discount => 400 (.strict()).
const addBody = z.object({ productId: z.uuid(), quantity }).strict();
const qtyBody = z.object({ quantity }).strict();
const couponBody = z.object({ code: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/) }).strict();

async function activeProduct(q: DB | Tx, id: string) {
  const [p] = await q
    .select({ id: products.id, stock: products.stock })
    .from(products)
    .where(and(eq(products.id, id), eq(products.active, true)));
  return p;
}

/**
 * Serializa toda mutación del carrito con el checkout del mismo usuario: ambos
 * toman el lock de la fila `carts` (FOR UPDATE), de modo que no se puede
 * modificar el carrito en medio de un checkout (evita snapshots inconsistentes
 * de cantidad/precio). El lock se libera al terminar la transacción.
 */
async function withCartLock<T>(userId: string, fn: (tx: Tx, cartId: string) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const cart = await getOrCreateCart(tx, userId);
    await tx.execute(sql`select 1 from carts where id = ${cart.id} for update`);
    return fn(tx, cart.id);
  });
}

route(cartRouter, "get", "/me/cart", "auth", async (req, res) => {
  res.json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "post", "/me/cart/items", "auth", async (req, res) => {
  const body = validate(addBody, req.body);
  const out = await withCartLock(req.user!.id, async (tx, cartId) => {
    const p = await activeProduct(tx, body.productId);
    if (!p) throw notFound();
    const [existing] = await tx
      .select({ q: cartItems.quantity })
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.productId, p.id)));
    const newQty = (existing?.q ?? 0) + body.quantity;
    if (newQty > 99 || newQty > p.stock) throw new HttpError(400, "Cantidad no disponible");
    await tx
      .insert(cartItems)
      .values({ cartId, productId: p.id, quantity: newQty })
      .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.productId], set: { quantity: newQty } });
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.status(201).json(out);
});

route(cartRouter, "patch", "/me/cart/items/:productId", "auth", async (req, res) => {
  const { productId } = validate(productIdParam, req.params);
  const body = validate(qtyBody, req.body);
  const out = await withCartLock(req.user!.id, async (tx, cartId) => {
    const p = await activeProduct(tx, productId);
    if (!p) throw notFound();
    if (body.quantity > p.stock) throw new HttpError(400, "Cantidad no disponible");
    const [row] = await tx
      .update(cartItems)
      .set({ quantity: body.quantity })
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.productId, productId)))
      .returning({ q: cartItems.quantity });
    if (!row) throw notFound();
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(out);
});

route(cartRouter, "delete", "/me/cart/items/:productId", "auth", async (req, res) => {
  const { productId } = validate(productIdParam, req.params);
  const out = await withCartLock(req.user!.id, async (tx, cartId) => {
    const [row] = await tx
      .delete(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.productId, productId)))
      .returning({ p: cartItems.productId });
    if (!row) throw notFound();
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(out);
});

route(cartRouter, "post", "/me/cart/coupon", "auth", limiters.coupon, async (req, res) => {
  const { code } = validate(couponBody, req.body);
  const normalized = normalizeCode(code);
  const out = await withCartLock(req.user!.id, async (tx, cartId) => {
    const current = await computeCart(tx, req.user!.id);
    const [coupon] = await tx.select().from(coupons).where(eq(coupons.code, normalized));
    const discount = await evaluateCoupon(tx, coupon, current.subtotalCents, req.user!.id);
    if (discount === null || !coupon) {
      log("warn", "coupon.invalid", { userId: req.user!.id, ip: req.ip });
      // Mensaje genérico: no revela si no existe, expiró o se agotó.
      throw new HttpError(400, "Cupón inválido");
    }
    await tx.update(carts).set({ couponId: coupon.id, updatedAt: sql`now()` }).where(eq(carts.id, cartId));
    log("info", "coupon.applied", { userId: req.user!.id });
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(out);
});

route(cartRouter, "delete", "/me/cart/coupon", "auth", async (req, res) => {
  const out = await withCartLock(req.user!.id, async (tx, cartId) => {
    await tx.update(carts).set({ couponId: null, updatedAt: sql`now()` }).where(eq(carts.id, cartId));
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(out);
});
