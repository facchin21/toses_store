import { Router } from "express";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { addresses } from "../db/schema.js";
import { csrfTokenFor } from "../middleware/csrf.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";

export const profileRouter = Router();

const text = (max: number) => z.string().trim().min(1).max(max);
// Sin regex con cuantificadores anidados (ReDoS).
export const addressBody = z
  .object({
    street: text(120),
    number: z.string().trim().min(1).max(20).regex(/^[0-9A-Za-z \-/]+$/),
    unit: z.string().trim().max(20).optional().nullable(),
    city: text(80),
    province: text(80),
    postalCode: z.string().trim().min(3).max(12).regex(/^[0-9A-Za-z \-]+$/),
    country: text(60),
    phone: z.string().trim().min(6).max(25).regex(/^[0-9+() \-]+$/),
  })
  .strict(); // role, email, id, userId... => 400

export async function getAddress(userId: string) {
  const [a] = await db
    .select({
      street: addresses.street,
      number: addresses.number,
      unit: addresses.unit,
      city: addresses.city,
      province: addresses.province,
      postalCode: addresses.postalCode,
      country: addresses.country,
      phone: addresses.phone,
    })
    .from(addresses)
    .where(eq(addresses.userId, userId));
  return a ?? null;
}

// Token anti-CSRF para nuestras rutas, atado a la sesión actual.
route(profileRouter, "get", "/api/csrf", "auth", (req, res) => {
  res.json({ token: csrfTokenFor(req.sessionId!) });
});

route(profileRouter, "get", "/me/profile", "auth", async (req, res) => {
  const u = req.user!;
  res.json({ name: u.name, email: u.email, role: u.role, address: await getAddress(u.id) });
});

route(profileRouter, "put", "/me/address", "auth", async (req, res) => {
  const body = validate(addressBody, req.body);
  const values = { ...body, unit: body.unit || null, updatedAt: new Date() };
  await db
    .insert(addresses)
    .values({ userId: req.user!.id, ...values })
    .onConflictDoUpdate({ target: addresses.userId, set: values });
  res.json({ address: await getAddress(req.user!.id) });
});
