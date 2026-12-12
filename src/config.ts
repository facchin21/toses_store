import { z } from "zod";

const isProd = process.env.NODE_ENV === "production";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  APP_BASE_URL: z.url().refine((u) => !u.endsWith("/"), "sin barra final"),
  BETTER_AUTH_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32, "BETTER_AUTH_SECRET debe tener >= 32 caracteres"),
  DATABASE_URL: z.string().min(1),
  MP_ACCESS_TOKEN: z.string().min(10),
  MP_WEBHOOK_SECRET: z.string().min(16),
  // Email transaccional (Resend). Opcional: sin key, los envíos se omiten (dev/test).
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Toses Store <onboarding@resend.dev>"),
  // Exigir email verificado para comprar. On por defecto; "false" lo desactiva.
  REQUIRE_EMAIL_VERIFICATION: z.enum(["true", "false"]).default("true"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Fail closed: sin configuración válida la app no arranca. No se imprimen valores.
  const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
  throw new Error(`Configuración inválida en variables de entorno: ${fields}`);
}

const env = parsed.data;

if (isProd) {
  if (!env.APP_BASE_URL.startsWith("https://")) throw new Error("APP_BASE_URL debe ser https en producción");
  if (!/sslmode=(require|verify-full)/.test(env.DATABASE_URL)) throw new Error("DATABASE_URL debe usar sslmode=require");
}

export const config = {
  ...env,
  isProd,
  isTest: env.NODE_ENV === "test",
  origin: new URL(env.APP_BASE_URL).origin,
  requireEmailVerification: env.REQUIRE_EMAIL_VERIFICATION !== "false",
} as const;
