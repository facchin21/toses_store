import { and, eq, inArray, sql } from "drizzle-orm";
import type { DB, Tx } from "../db/client.js";
import { coupons, orders } from "../db/schema.js";

export type Coupon = typeof coupons.$inferSelect;

/** Normaliza el código: mayúsculas, solo A-Z 0-9 - _. */
export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Calcula el descuento en centavos o null si el cupón no aplica.
 * No distingue motivos (expirado, inexistente, agotado...) hacia afuera.
 */
export async function evaluateCoupon(
  q: DB | Tx,
  coupon: Coupon | undefined,
  subtotalCents: number,
  userId: string,
  now = new Date(),
): Promise<number | null> {
  if (!coupon || !coupon.active) return null;
  if (coupon.startsAt && coupon.startsAt > now) return null;
  if (coupon.expiresAt && coupon.expiresAt <= now) return null;
  if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) return null;
  if (subtotalCents < coupon.minSubtotalCents || subtotalCents <= 0) return null;

  const [used] = await q
    .select({ n: sql<number>`count(*)::int` })
    .from(orders)
    .where(
      and(
        eq(orders.userId, userId),
        eq(orders.couponId, coupon.id),
        inArray(orders.status, ["pending_payment", "paid", "shipped"]),
      ),
    );
  if ((used?.n ?? 0) >= coupon.maxUsesPerUser) return null;

  const raw =
    coupon.type === "percent"
      ? Math.floor((subtotalCents * Math.min(Math.max(coupon.value, 1), 100)) / 100)
      : coupon.value;
  // El total nunca queda negativo.
  return Math.max(0, Math.min(raw, subtotalCents));
}
