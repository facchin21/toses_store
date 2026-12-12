// Aplica las migraciones de drizzle/ con el rol DUEÑO (DDL). Correr desde tu máquina:
//   npm run db:migrate
import "../src/load-env.js";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const url = process.env.DATABASE_URL_MIGRATIONS;
if (!url) throw new Error("Falta DATABASE_URL_MIGRATIONS");

const pool = new pg.Pool({ connectionString: url, max: 1 });
await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
console.log("Migraciones aplicadas.");
await pool.end();
