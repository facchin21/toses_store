import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { cartItems, carts, orders } from "../db/schema.js";
import { log } from "../lib/log.js";
import { amountToCents } from "../lib/money.js";
import { getMpOrder, MP_ORDER_ID_RE } from "./mp.js";

export type VerifyOutcome =
  | "paid"
  | "already_paid"
  | "not_approved"
  | "unknown_order"
  | "mismatch"
  | "not_pending";

type MpOrder = Pick<
  Awaited<ReturnType<typeof getMpOrder>>,
  "id" | "status" | "status_detail" | "external_reference" | "total_amount" | "total_paid_amount" | "currency"
>;

/**
 * Chequeos puros sobre la order de MP vs. la nuestra (testeables sin red).
 * Nunca se confía en el body del webhook: `mp` viene de consultar la API.
 */
export function checkMpOrder(
  mp: MpOrder,
  ours: { id: string; totalCents: number; mpOrderId: string | null; currency: string },
): "ok" | "not_approved" | "mismatch" {
  if (mp.status !== "processed" || mp.status_detail !== "accredited") return "not_approved";
  if (mp.external_reference !== ours.id) return "mismatch";
  if (!ours.mpOrderId || mp.id !== ours.mpOrderId) return "mismatch";
  if ((mp.currency ?? "").toUpperCase() !== ours.currency) return "mismatch";
  const total = amountToCents(mp.total_amount);
  const paid = amountToCents(mp.total_paid_amount);
  if (total !== ours.totalCents || paid !== ours.totalCents) return "mismatch";
  return "ok";
}

/**
 * Consulta la order en MP (server-to-server) y, si todo coincide, marca la
 * orden como pagada en una transacción. Idempotente.
 */
export async function verifyAndApplyMpOrder(mpOrderId: string): Promise<VerifyOutcome> {
  if (!MP_ORDER_ID_RE.test(mpOrderId)) return "unknown_order";
  const mp = await getMpOrder(mpOrderId); // errores de red -> se propagan (MP reintenta)
  const ref = mp.external_reference ?? "";
  if (!/^[0-9a-f-]{36}$/.test(ref)) return "unknown_order";

  return db.transaction(async (tx) => {
    const [ours] = await tx.select().from(orders).where(eq(orders.id, ref)).for("update");
    if (!ours) return "unknown_order";
    if (ours.status === "paid" || ours.status === "shipped") {
      return ours.mpOrderId === mpOrderId ? "already_paid" : "mismatch";
    }
    const check = checkMpOrder(mp, ours);
    if (check !== "ok") {
      if (check === "mismatch") log("warn", "payment.mismatch", { orderId: ours.id, mpOrderId });
      return check;
    }
    if (ours.status !== "pending_payment") {
      // Pago acreditado para una orden expirada/cancelada: requiere revisión manual.
      log("error", "payment.paid_non_pending_order", { orderId: ours.id, status: ours.status, mpOrderId });
      return "not_pending";
    }
    const paymentId = mp.transactions?.payments?.[0]?.id ?? null;
    await tx
      .update(orders)
      .set({ status: "paid", paidAt: new Date(), mpPaymentId: paymentId, updatedAt: new Date() })
      .where(and(eq(orders.id, ours.id), eq(orders.status, "pending_payment")));
    // El cupón ya se consumió (reservó) al crear la orden. Se vacía el carrito.
    const [cart] = await tx.select({ id: carts.id }).from(carts).where(eq(carts.userId, ours.userId)).for("update");
    if (cart) {
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx.update(carts).set({ couponId: null, updatedAt: sql`now()` }).where(eq(carts.id, cart.id));
    }
    log("info", "payment.order_paid", { orderId: ours.id, mpOrderId, totalCents: ours.totalCents });
    return "paid";
  });
}
