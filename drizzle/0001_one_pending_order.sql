-- Si quedó más de un pending_payment por usuario (p. ej. el escaneo), se cancela
-- el más nuevo y se devuelve el stock y el uso de cupón antes de crear el índice.
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at, id) AS n
  FROM orders
  WHERE status = 'pending_payment'
),
dupes AS (
  UPDATE orders SET status = 'cancelled', updated_at = now()
  WHERE id IN (SELECT id FROM ranked WHERE n > 1)
  RETURNING id, coupon_id
),
stock AS (
  UPDATE products p SET stock = p.stock + x.q, updated_at = now()
  FROM (
    SELECT oi.product_id, sum(oi.quantity)::int AS q
    FROM order_items oi
    JOIN dupes d ON d.id = oi.order_id
    GROUP BY oi.product_id
  ) x
  WHERE p.id = x.product_id
  RETURNING 1
),
cpn AS (
  UPDATE coupons c SET used_count = greatest(c.used_count - x.n, 0)
  FROM (
    SELECT coupon_id, count(*)::int AS n
    FROM dupes
    WHERE coupon_id IS NOT NULL
    GROUP BY coupon_id
  ) x
  WHERE c.id = x.coupon_id
  RETURNING 1
)
SELECT (SELECT count(*) FROM dupes) AS cancelled, (SELECT count(*) FROM stock) AS stock_rows, (SELECT count(*) FROM cpn) AS coupons;
--> statement-breakpoint
CREATE UNIQUE INDEX "orders_one_pending_per_user_uq" ON "orders" USING btree ("user_id") WHERE "orders"."status" = 'pending_payment';
