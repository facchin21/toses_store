import { createHmac } from "node:crypto";
import request from "supertest";
import type { Express } from "express";
import { eq } from "drizzle-orm";

export const ORIGIN = "http://localhost:3000";
let ipCounter = 10;
export const nextIp = () => `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
let userCounter = 0;

export type TestUser = Awaited<ReturnType<typeof newUser>>;

export async function newUser(app: Express, opts: { admin?: boolean; unverified?: boolean } = {}) {
  const ip = nextIp();
  const agent = request.agent(app);
  const email = `user${Date.now()}${userCounter++}@test.local`;
  const password = "Correct-Horse-Battery-9";
  const su = await agent.post("/api/auth/sign-up/email").set({ Origin: ORIGIN, "X-Forwarded-For": ip }).send({ email, password, name: "Tester" });
  if (su.status !== 200) throw new Error(`sign-up ${su.status} ${JSON.stringify(su.body)}`);
  {
    const { db } = await import("../src/db/client.js");
    const { user } = await import("../src/db/schema.js");
    const patch: { role?: string; emailVerified?: boolean } = {};
    if (opts.admin) patch.role = "admin";
    if (!opts.unverified) patch.emailVerified = true; // por defecto los usuarios de test están verificados
    if (Object.keys(patch).length) await db.update(user).set(patch).where(eq(user.email, email));
  }
  const si = await agent.post("/api/auth/sign-in/email").set({ Origin: ORIGIN, "X-Forwarded-For": ip }).send({ email, password });
  if (si.status !== 200) throw new Error(`sign-in ${si.status}`);
  const csrf = (await agent.get("/api/csrf").set("X-Forwarded-For", ip)).body.token as string;
  const h = (extra: Record<string, string> = {}) => ({ Origin: ORIGIN, "X-Forwarded-For": ip, "X-CSRF-Token": csrf, ...extra });
  return { agent, ip, email, password, csrf, h, cookies: si.headers["set-cookie"] as unknown as string[] };
}

export function signWebhook(dataId: string, requestId: string, secret: string, tsMs = Date.now()) {
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${tsMs};`;
  const v1 = createHmac("sha256", secret).update(manifest).digest("hex");
  return `ts=${tsMs},v1=${v1}`;
}

export async function seedProducts() {
  const { db } = await import("../src/db/client.js");
  const { products, coupons } = await import("../src/db/schema.js");
  const rows = await db
    .insert(products)
    .values(
      Array.from({ length: 12 }, (_, i) => ({
        name: `Producto ${i} ${i === 3 ? "100%_especial" : ""}`.trim(),
        description: "desc",
        category: i % 2 ? "ropa" : "hogar",
        priceCents: 1000_00 * (i + 1),
        stock: 5,
      })),
    )
    .returning({ id: products.id, priceCents: products.priceCents });
  await db
    .insert(coupons)
    .values([
      { code: "VALIDO10", type: "percent", value: 10, maxUses: 100, maxUsesPerUser: 5 },
      { code: "VENCIDO", type: "percent", value: 50, expiresAt: new Date("2024-01-01") },
      { code: "GIGANTE", type: "fixed", value: 99_999_999, maxUsesPerUser: 5 },
    ])
    .onConflictDoNothing();
  return rows;
}

export const ADDRESS = {
  street: "Av. Siempre Viva", number: "742", city: "Springfield", province: "Buenos Aires",
  postalCode: "1414", country: "Argentina", phone: "+54 11 5555-5555",
};
