import { Router } from "express";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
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

async function activeProduct(id: string) {
  const [p] = await db
    .select({ id: products.id, stock: products.stock })
    .from(products)
    .where(and(eq(products.id, id), eq(products.active, true)));
  return p;
}

route(cartRouter, "get", "/me/cart", "auth", async (req, res) => {
  res.json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "post", "/me/cart/items", "auth", async (req, res) => {
  const body = validate(addBody, req.body);
  const p = await activeProduct(body.productId);
  if (!p) throw notFound();
  const cart = await getOrCreateCart(db, req.user!.id);
  const [existing] = await db
    .select({ q: cartItems.quantity })
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.productId, p.id)));
  const newQty = (existing?.q ?? 0) + body.quantity;
  if (newQty > 99 || newQty > p.stock) throw new HttpError(400, "Cantidad no disponible");
  await db
    .insert(cartItems)
    .values({ cartId: cart.id, productId: p.id, quantity: newQty })
    .onConflictDoUpdate({ target: [cartItems.cartId, cartItems.productId], set: { quantity: newQty } });
  res.status(201).json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "patch", "/me/cart/items/:productId", "auth", async (req, res) => {
  const { productId } = validate(productIdParam, req.params);
  const body = validate(qtyBody, req.body);
  const p = await activeProduct(productId);
  if (!p) throw notFound();
  if (body.quantity > p.stock) throw new HttpError(400, "Cantidad no disponible");
  const cart = await getOrCreateCart(db, req.user!.id);
  const [row] = await db
    .update(cartItems)
    .set({ quantity: body.quantity })
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.productId, productId)))
    .returning({ q: cartItems.quantity });
  if (!row) throw notFound();
  res.json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "delete", "/me/cart/items/:productId", "auth", async (req, res) => {
  const { productId } = validate(productIdParam, req.params);
  const cart = await getOrCreateCart(db, req.user!.id);
  const [row] = await db
    .delete(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.productId, productId)))
    .returning({ p: cartItems.productId });
  if (!row) throw notFound();
  res.json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "post", "/me/cart/coupon", "auth", limiters.coupon, async (req, res) => {
  const { code } = validate(couponBody, req.body);
  const normalized = normalizeCode(code);
  const current = await computeCart(db, req.user!.id);
  const [coupon] = await db.select().from(coupons).where(eq(coupons.code, normalized));
  const discount = await evaluateCoupon(db, coupon, current.subtotalCents, req.user!.id);
  if (discount === null || !coupon) {
    log("warn", "coupon.invalid", { userId: req.user!.id, ip: req.ip });
    // Mensaje genérico: no revela si no existe, expiró o se agotó.
    throw new HttpError(400, "Cupón inválido");
  }
  await db
    .update(carts)
    .set({ couponId: coupon.id, updatedAt: sql`now()` })
    .where(eq(carts.id, current.cartId));
  log("info", "coupon.applied", { userId: req.user!.id });
  res.json(publicCart(await computeCart(db, req.user!.id)));
});

route(cartRouter, "delete", "/me/cart/coupon", "auth", async (req, res) => {
  await db.update(carts).set({ couponId: null, updatedAt: sql`now()` }).where(eq(carts.userId, req.user!.id));
  res.json(publicCart(await computeCart(db, req.user!.id)));
});
