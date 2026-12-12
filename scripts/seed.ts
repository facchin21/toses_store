// Seed: 12 productos, 1 admin (credenciales por variables de entorno) y 2 cupones
// (uno válido, uno vencido). Idempotente. Correr desde tu máquina: npm run db:seed
import "../src/load-env.js";
import sharp from "sharp";
import { eq, sql } from "drizzle-orm";

const { db, pool } = await import("../src/db/client.js");
const { auth } = await import("../src/auth/auth.js");
const { coupons, productImages, products, user } = await import("../src/db/schema.js");

const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD;
if (!adminEmail || !adminPassword || adminPassword.length < 12) {
  throw new Error("Definí ADMIN_EMAIL y ADMIN_PASSWORD (>= 12 caracteres) para el seed");
}

const CATALOG: Array<[string, string, string, number, number, string]> = [
  ["Remera de algodón orgánico", "Remera unisex de algodón peinado 24/1.", "ropa", 18_900_00, 40, "#c8553d"],
  ["Buzo canguro", "Frisa invisible, capucha con cordón.", "ropa", 42_500_00, 25, "#588b8b"],
  ["Campera rompevientos", "Liviana, repelente al agua, plegable.", "ropa", 68_000_00, 15, "#28536b"],
  ["Zapatillas urbanas", "Capellada de lona y suela vulcanizada.", "calzado", 79_900_00, 20, "#f2a541"],
  ["Borcegos de cuero", "Cuero vacuno, suela de goma cosida.", "calzado", 135_000_00, 8, "#6b4226"],
  ["Mochila 25 L", "Bolsillo acolchado para notebook de 15\".", "accesorios", 54_300_00, 30, "#3d405b"],
  ["Gorra de gabardina", "Ajustable, visera curva.", "accesorios", 12_500_00, 50, "#81b29a"],
  ["Taza de cerámica", "Esmaltada, 350 ml, apta microondas.", "hogar", 8_900_00, 60, "#e07a5f"],
  ["Manta tejida", "Tejido de punto grueso, 130 x 170 cm.", "hogar", 39_900_00, 12, "#9a8c98"],
  ["Lámpara de escritorio LED", "Brazo articulado, 3 temperaturas de luz.", "hogar", 46_700_00, 18, "#4a4e69"],
  ["Auriculares inalámbricos", "Bluetooth 5.3, 30 h de batería.", "tecnologia", 89_000_00, 22, "#22223b"],
  ["Cargador USB-C 65 W", "GaN, dos puertos USB-C y uno USB-A.", "tecnologia", 33_400_00, 35, "#2a9d8f"],
];

async function swatch(color: string): Promise<Buffer> {
  return sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).webp({ quality: 80 }).toBuffer();
}

// --- Productos (solo si la tabla está vacía)
const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(products);
if (n === 0) {
  for (const [name, description, category, priceCents, stock, color] of CATALOG) {
    const [img] = await db.insert(productImages).values({ mime: "image/webp", data: await swatch(color) }).returning({ id: productImages.id });
    await db.insert(products).values({ name, description, category, priceCents, stock, imageId: img!.id });
  }
  console.log(`${CATALOG.length} productos creados.`);
} else {
  console.log(`Ya hay ${n} productos: no se agregan.`);
}

// --- Cupones
const now = Date.now();
await db
  .insert(coupons)
  .values([
    {
      code: "BIENVENIDA10",
      type: "percent",
      value: 10,
      active: true,
      startsAt: new Date(now - 86_400_000),
      expiresAt: new Date(now + 365 * 86_400_000),
      maxUses: 500,
      maxUsesPerUser: 1,
      minSubtotalCents: 10_000_00,
    },
    {
      code: "VERANO2024",
      type: "fixed",
      value: 5_000_00,
      active: true,
      startsAt: new Date("2024-01-01T00:00:00Z"),
      expiresAt: new Date("2024-03-01T00:00:00Z"),
      maxUses: 100,
      maxUsesPerUser: 1,
      minSubtotalCents: 0,
    },
  ])
  .onConflictDoNothing();
console.log("Cupones: BIENVENIDA10 (válido, 10%, mín. $10.000) y VERANO2024 (vencido).");

// --- Admin: se registra como cualquier usuario y luego se promueve por DB.
let [admin] = await db.select({ id: user.id }).from(user).where(eq(user.email, adminEmail));
if (!admin) {
  await auth.api.signUpEmail({ body: { email: adminEmail, password: adminPassword, name: "Administración" } });
  [admin] = await db.select({ id: user.id }).from(user).where(eq(user.email, adminEmail));
}
if (!admin) throw new Error("No se pudo crear el admin");
await db.update(user).set({ role: "admin" }).where(eq(user.id, admin.id));
console.log(`Admin listo: ${adminEmail}`);

await pool.end();
