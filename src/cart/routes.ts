import { Router } from "express";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import type { Tx } from "../db/client.js";
import { cartItems, carts, coupons, products } from "../db/schema.js";
import { HttpError, notFound } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { productIdParam, quantity } from "../lib/schemas.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";
import { evaluateCoupon, normalizeCode } from "../coupons/service.js";
import { computeCart, getOrCreateCart, lockCart, publicCart } from "./service.js";

export const cartRouter = Router();

// El cliente manda SOLO productId y cantidad. price/total/discount => 400 (.strict()).
const addBody = z.object({ productId: z.uuid(), quantity }).strict();
const qtyBody = z.object({ quantity }).strict();
// Solo ASCII. El chequeo corre antes del trim: un NBSP o un homoglifo no se
// normaliza a un código válido. Arrays fallan porque code es string. El lookup
// y el tope por usuario usan el id del cupón, no el texto crudo.
const couponCode = z
  .string()
  .max(40)
  .refine((s) => !/[^\t\n\r\x20-\x7E]/.test(s))
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/);
const couponBody = z.object({ code: couponCode }).strict();

async function lockActiveProduct(tx: Tx, id: string) {
  const [p] = await tx
    .select({ id: products.id, stock: products.stock, active: products.active })
    .from(products)
    .where(eq(products.id, id))
    .for("update");
  if (!p?.active) return undefined;
  return p;
}

route(cartRouter, "get", "/me/cart", "auth", async (req, res) => {
  res.json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "post", "/me/cart/items", "auth", async (req, res) => {
  const body = validate(addBody, req.body);
  const view = await db.transaction(async (tx) => {
    await lockCart(tx, req.user!.id);
    const p = await lockActiveProduct(tx, body.productId);
    if (!p) throw notFound();
    const cart = await getOrCreateCart(tx, req.user!.id);
    const [existing] = await tx
      .select({ q: cartItems.quantity })
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.productId, p.id)));
    const newQty = (existing?.q ?? 0) + body.quantity;
    if (newQty > 99 || newQty > p.stock) throw new HttpError(400, "Cantidad no disponible");
    await tx
      .insert(cartItems)
      .values({ cartId: cart.id, productId: p.id, quantity: newQty })
      .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.productId], set: { quantity: newQty } });
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.status(201).json(view);
});

route(cartRouter, "patch", "/me/cart/items/:productId", "auth", async (req, res) => {
  const { productId } = validate(productIdParam, req.params);
  const body = validate(qtyBody, req.body);
  const view = await db.transaction(async (tx) => {
    await lockCart(tx, req.user!.id);
    const p = await lockActiveProduct(tx, productId);
    if (!p) throw notFound();
    if (body.quantity > p.stock) throw new HttpError(400, "Cantidad no disponible");
    const cart = await getOrCreateCart(tx, req.user!.id);
    const [row] = await tx
      .update(cartItems)
      .set({ quantity: body.quantity })
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.productId, productId)))
      .returning({ q: cartItems.quantity });
    if (!row) throw notFound();
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(view);
});

route(cartRouter, "delete", "/me/cart/items/:productId", "auth", async (req, res) => {
  const { productId } = validate(productIdParam, req.params);
  const view = await db.transaction(async (tx) => {
    await lockCart(tx, req.user!.id);
    const cart = await getOrCreateCart(tx, req.user!.id);
    const [row] = await tx
      .delete(cartItems)
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.productId, productId)))
      .returning({ p: cartItems.productId });
    if (!row) throw notFound();
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(view);
});

route(cartRouter, "post", "/me/cart/coupon", "auth", limiters.coupon, async (req, res) => {
  const { code } = validate(couponBody, req.body);
  const normalized = normalizeCode(code);
  const view = await db.transaction(async (tx) => {
    await lockCart(tx, req.user!.id);
    const current = await computeCart(tx, req.user!.id);
    const [coupon] = await tx.select().from(coupons).where(eq(coupons.code, normalized));
    const discount = await evaluateCoupon(tx, coupon, current.subtotalCents, req.user!.id);
    if (discount === null || !coupon) {
      log("warn", "coupon.invalid", { userId: req.user!.id, ip: req.ip });
      // Mensaje genérico: no revela si no existe, expiró o se agotó.
      throw new HttpError(400, "Cupón inválido");
    }
    await tx.update(carts).set({ couponId: coupon.id, updatedAt: sql`now()` }).where(eq(carts.id, current.cartId));
    return publicCart(await computeCart(tx, req.user!.id));
  });
  log("info", "coupon.applied", { userId: req.user!.id });
  res.json(view);
});

route(cartRouter, "delete", "/me/cart/coupon", "auth", async (req, res) => {
  const view = await db.transaction(async (tx) => {
    await lockCart(tx, req.user!.id);
    await tx.update(carts).set({ couponId: null, updatedAt: sql`now()` }).where(eq(carts.userId, req.user!.id));
    return publicCart(await computeCart(tx, req.user!.id));
  });
  res.json(view);
});
