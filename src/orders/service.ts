import { pool } from "../db/client.js";
import { log } from "../lib/log.js";

export const PENDING_TTL_MINUTES = 35; // > expiration_time de MP (30 min)

/**
 * Expira órdenes pendientes vencidas y libera stock y usos de cupón, en una
 * sola sentencia (atómica). Se invoca de forma perezosa desde checkout y listados.
 */
export async function expireStaleOrders(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `with expired as (
       update orders set status = 'expired', updated_at = now()
       where status = 'pending_payment' and created_at < now() - ($1::int * interval '1 minute')
       returning id, coupon_id
     ),
     stock as (
       update products p set stock = p.stock + x.q, updated_at = now()
       from (select oi.product_id, sum(oi.quantity)::int q
             from order_items oi join expired e on e.id = oi.order_id
             group by oi.product_id) x
       where p.id = x.product_id
       returning 1
     ),
     cpn as (
       update coupons c set used_count = greatest(c.used_count - x.n, 0)
       from (select coupon_id, count(*)::int n from expired where coupon_id is not null group by coupon_id) x
       where c.id = x.coupon_id
       returning 1
     )
     select count(*)::int as n from expired`,
    [PENDING_TTL_MINUTES],
  );
  const n = rows[0]?.n ?? 0;
  if (n > 0) log("info", "orders.expired", { count: n });
  return n;
}

/** Cancela una orden propia pendiente (p. ej. si falló la creación en MP) liberando reservas. */
export async function cancelPendingOrder(orderId: string): Promise<void> {
  await pool.query(
    `with c as (
       update orders set status = 'cancelled', updated_at = now()
       where id = $1 and status = 'pending_payment'
       returning id, coupon_id
     ),
     s as (
       update products p set stock = p.stock + oi.quantity, updated_at = now()
       from order_items oi join c on c.id = oi.order_id
       where p.id = oi.product_id
       returning 1
     )
     update coupons set used_count = greatest(used_count - 1, 0)
     where id = (select coupon_id from c)`,
    [orderId],
  );
}
