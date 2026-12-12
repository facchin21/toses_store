import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { config } from "../config.js";
import * as schema from "./schema.js";

export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 5_000,
  // Timeout del lado del cliente: ninguna query cuelga la función. (No se usa
  // statement_timeout como parámetro de arranque: el pooler de Neon/PgBouncer lo rechaza.)
  query_timeout: 10_000,
  application_name: "toses-store",
});

pool.on("error", () => {
  // Un cliente ocioso que se cae no debe tumbar el proceso; el pool lo reemplaza.
});

export const db = drizzle(pool, { schema });
export type DB = typeof db;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
