import { and, eq } from "drizzle-orm";
import { db, type DB, type Tx } from "../db/client.js";
import { cartItems, carts, coupons, products } from "../db/schema.js";
import { lockUser } from "../lib/user-lock.js";
import { evaluateCoupon } from "../coupons/service.js";

/** Lock asesor + fila del carrito. Mismo orden en checkout y en las mutaciones. */
export async function lockCart(tx: Tx, userId: string) {
  await lockUser(tx, userId);
  const cart = await getOrCreateCart(tx, userId);
  await tx.select({ id: carts.id }).from(carts).where(eq(carts.id, cart.id)).for("update");
  return cart;
}

/**
 * Si crear la preferencia de MP falla, el pedido se cancela y el carrito
 * tiene que volver. No pisa un carrito que el usuario ya haya vuelto a armar.
 */
export async function restoreCartIfEmpty(
  userId: string,
  lines: { productId: string; quantity: number }[],
  couponId: string | null,
) {
  if (lines.length === 0) return;
  await db.transaction(async (tx) => {
    const cart = await lockCart(tx, userId);
    const existing = await tx
      .select({ productId: cartItems.productId })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id));
    if (existing.length > 0) return;
    await tx.insert(cartItems).values(lines.map((l) => ({ cartId: cart.id, productId: l.productId, quantity: l.quantity })));
    if (couponId) await tx.update(carts).set({ couponId, updatedAt: new Date() }).where(eq(carts.id, cart.id));
  });
}

export async function getOrCreateCart(q: DB | Tx, userId: string) {
  await q.insert(carts).values({ userId }).onConflictDoNothing();
  const [cart] = await q.select().from(carts).where(eq(carts.userId, userId));
  return cart!;
}

export type CartView = Awaited<ReturnType<typeof computeCart>>;

/**
 * Totales SIEMPRE calculados en el servidor con los precios actuales de la DB.
 * Todo en centavos enteros.
 */
export async function computeCart(q: DB | Tx, userId: string) {
  const cart = await getOrCreateCart(q, userId);
  const rows = await q
    .select({
      productId: products.id,
      name: products.name,
      unitPriceCents: products.priceCents,
      stock: products.stock,
      active: products.active,
      imageId: products.imageId,
      quantity: cartItems.quantity,
    })
    .from(cartItems)
    .innerJoin(products, eq(products.id, cartItems.productId))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(products.name);

  const lines = rows.map((r) => ({
    productId: r.productId,
    name: r.name,
    imageId: r.imageId,
    unitPriceCents: r.unitPriceCents,
    quantity: r.quantity,
    lineTotalCents: r.unitPriceCents * r.quantity,
    available: r.active && r.stock >= r.quantity,
  }));
  const subtotalCents = lines.reduce((s, l) => s + l.lineTotalCents, 0);

  let coupon: { code: string } | null = null;
  let discountCents = 0;
  let couponRow;
  if (cart.couponId) {
    [couponRow] = await q.select().from(coupons).where(eq(coupons.id, cart.couponId));
    const d = await evaluateCoupon(q, couponRow, subtotalCents, userId);
    if (d === null) {
      // Ya no aplica (expiró, se agotó, bajó el subtotal): se quita del carrito.
      await q.update(carts).set({ couponId: null, updatedAt: new Date() }).where(eq(carts.id, cart.id));
      couponRow = undefined;
    } else {
      discountCents = d;
      coupon = { code: couponRow!.code };
    }
  }
  const totalCents = Math.max(0, subtotalCents - discountCents);
  return { cartId: cart.id, lines, subtotalCents, discountCents, totalCents, coupon, couponRow, currency: "ARS" as const };
}

export function publicCart(c: CartView) {
  const { cartId: _c, couponRow: _r, ...rest } = c;
  return rest;
}

export async function cartHasProduct(q: DB | Tx, cartId: string, productId: string) {
  const [r] = await q
    .select({ quantity: cartItems.quantity })
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cartId), eq(cartItems.productId, productId)));
  return r;
}
