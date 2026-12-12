import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";

/**
 * Serializa carrito y checkout de un mismo usuario.
 * pg_advisory_xact_lock dura lo que la transacción: se libera en commit/rollback
 * y funciona con el pooler de Neon (PgBouncer en modo transaction). El
 * SELECT … FOR UPDATE de carts no alcanza solo: no bloquea cart_items, y aunque
 * serialice, cada checkout volvía a leer el mismo carrito y creaba otra orden.
 */
export async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 4815162342::bigint))`);
}
