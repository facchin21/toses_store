// Crea (o actualiza) el rol de APLICACIÓN con mínimo privilegio y le da permisos
// solo de datos (SELECT/INSERT/UPDATE/DELETE) sobre las tablas de la app.
// Se corre con el rol dueño:  npm run db:roles
//
// Importante en Neon: los roles creados desde la Console/API quedan como miembros
// de neon_superuser (CREATEDB, CREATEROLE...). Por eso este rol se crea por SQL.
import "../src/load-env.js";
import pg from "pg";

const url = process.env.DATABASE_URL_MIGRATIONS;
const role = process.env.APP_DB_ROLE ?? "app_user";
const password = process.env.APP_DB_PASSWORD;
if (!url) throw new Error("Falta DATABASE_URL_MIGRATIONS");
if (!password || password.length < 24) throw new Error("APP_DB_PASSWORD debe tener >= 24 caracteres (openssl rand -base64 32)");
if (!/^[a-z_][a-z0-9_]{2,40}$/.test(role)) throw new Error("APP_DB_ROLE inválido");

const client = new pg.Client({ connectionString: url });
await client.connect();
const ident = client.escapeIdentifier(role);
const lit = client.escapeLiteral(password);

const exists = await client.query("select 1 from pg_roles where rolname = $1", [role]);
if (exists.rowCount === 0) {
  await client.query(`create role ${ident} with login password ${lit} nosuperuser nocreatedb nocreaterole noinherit`);
  console.log(`Rol ${role} creado.`);
} else {
  await client.query(`alter role ${ident} with login password ${lit} nosuperuser nocreatedb nocreaterole noinherit`);
  console.log(`Rol ${role} actualizado.`);
}

const db = (await client.query("select current_database() as d")).rows[0].d as string;
const stmts = [
  `revoke all on database ${client.escapeIdentifier(db)} from ${ident}`,
  `grant connect on database ${client.escapeIdentifier(db)} to ${ident}`,
  `revoke create on schema public from public`,
  `revoke all on schema public from ${ident}`,
  `grant usage on schema public to ${ident}`,
  `revoke all on all tables in schema public from ${ident}`,
  // Datos de la app: lectura/escritura sin DDL.
  `grant select, insert, update, delete on all tables in schema public to ${ident}`,
  // audit_log es append-only para la app.
  `revoke update, delete on table audit_log from ${ident}`,
  // Historial de migraciones: nada.
  `revoke all on all tables in schema drizzle from ${ident}`,
  `grant usage, select on all sequences in schema public to ${ident}`,
];
for (const s of stmts) {
  try { await client.query(s); } catch (e) {
    if (!String((e as Error).message).includes("schema \"drizzle\" does not exist")) throw e;
  }
}
console.log("Permisos aplicados. La app debe conectarse con este rol (DATABASE_URL).");
console.log("Si agregás tablas nuevas, volvé a correr: npm run db:roles");
await client.end();
