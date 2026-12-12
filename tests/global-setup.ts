// Crea una base de test limpia (Postgres real, p. ej. el contenedor de Docker) y aplica migraciones.
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgresql://neondb_owner:ownerpass@localhost:55432/toses_test");
  const dbName = url.pathname.slice(1);
  if (!/^[a-z_]*test[a-z_]*$/.test(dbName)) throw new Error("La base de test debe llamarse *test* (protección contra borrar otra base)");
  const adminUrl = new URL(url); adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`drop database if exists ${dbName} with (force)`);
  await admin.query(`create database ${dbName}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
  await pool.end();
}
