import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { z } from "zod";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { authSchema } from "../db/schema.js";
import { log } from "../lib/log.js";
import { hit, peek } from "../middleware/rate-limit.js";
import { hashPassword, MAX_PASSWORD, MIN_PASSWORD, verifyPassword } from "./password.js";
import { isCommonPassword } from "./common-passwords.js";
import { sendEmail, verificationEmail } from "../lib/mailer.js";

// Bloqueo de login en dos niveles (los umbrales son públicos: el repo es abierto).
// - email + IP: 5 fallos / 15 min. Frena la fuerza bruta desde un origen sin que
//   un atacante pueda dejar afuera a la víctima (ella entra desde otra IP).
// - solo email: 20 fallos / 15 min. Frena la fuerza bruta distribuida en muchas IPs.
const LOGIN_FAIL_WINDOW_MS = 15 * 60_000;
const LOGIN_FAIL_MAX_PER_IP = 5;
const LOGIN_FAIL_MAX_PER_EMAIL = 20;

/** Endpoints de Better Auth que la app usa. Todo lo demás se bloquea (ver app.ts y disabledPaths). */
export const ALLOWED_AUTH_PATHS = new Set([
  "/sign-up/email",
  "/sign-in/email",
  "/sign-out",
  "/get-session",
  "/change-password",
  "/verify-email", // GET con token del email (verificación)
  "/send-verification-email", // POST: reenviar el email de verificación
]);

const signUpBody = z
  .object({
    email: z.email().max(254),
    password: z.string().min(MIN_PASSWORD).max(MAX_PASSWORD),
    name: z.string().trim().min(1).max(60),
  })
  .strict(); // "role", "emailVerified", "image"... -> rechazado (mass assignment)

const signInBody = z
  .object({
    email: z.string().max(254),
    password: z.string().max(MAX_PASSWORD),
    rememberMe: z.boolean().optional(),
  })
  .strict();

const changePasswordBody = z
  .object({
    currentPassword: z.string().max(MAX_PASSWORD),
    newPassword: z.string().min(MIN_PASSWORD).max(MAX_PASSWORD),
    revokeOtherSessions: z.boolean().optional(),
  })
  .strict();

// IP del cliente para el lockout/logs, consistente con express-rate-limit (req.ip).
// Con `trust proxy: 1`, Express atribuye la IP al elemento MÁS A LA DERECHA del XFF
// (el que habló con el proxy de confianza). Tomar el izquierdo sería falsificable
// detrás de >1 salto; en Vercel ambos coinciden, pero así queda robusto.
const reqIp = (headers?: Headers) => {
  const parts = headers?.get("x-forwarded-for")?.split(",").map((p) => p.trim()).filter(Boolean);
  return parts?.at(-1);
};
const normEmail = (email: string) => email.trim().toLowerCase();
const emailKey = (email: string) => `login-fail:email:${normEmail(email)}`;
const emailIpKey = (email: string, ip: string | undefined) => `login-fail:ip-email:${ip ?? "unknown"}:${normEmail(email)}`;

function badInput(): never {
  throw new APIError("BAD_REQUEST", { message: "Datos inválidos" });
}

export const auth = betterAuth({
  appName: "Toses Store",
  baseURL: config.BETTER_AUTH_URL, // fijo: nunca inferido de headers
  secret: config.BETTER_AUTH_SECRET,
  trustedOrigins: [config.origin],
  database: drizzleAdapter(db, { provider: "pg", schema: authSchema }),
  telemetry: { enabled: false },

  emailAndPassword: {
    enabled: true,
    minPasswordLength: MIN_PASSWORD,
    maxPasswordLength: MAX_PASSWORD,
    // Sin auto sign-in: el registro responde igual exista o no el email (anti enumeración).
    autoSignIn: false,
    // El bloqueo "verificado para comprar" lo aplica la app en el checkout
    // (config.requireEmailVerification). No bloqueamos el sign-in para no romper
    // a los usuarios ya existentes ni la navegación/carrito.
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
    password: { hash: hashPassword, verify: verifyPassword },
  },

  emailVerification: {
    sendOnSignUp: true, // manda el email al registrarse (aunque autoSignIn esté off)
    autoSignInAfterVerification: false,
    expiresIn: 60 * 60 * 24, // 24 h
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail({ to: user.email, ...verificationEmail(user.name, url) });
    },
  },

  user: {
    additionalFields: {
      role: { type: "string", input: false, required: false, defaultValue: "customer" },
    },
    changeEmail: { enabled: false },
    deleteUser: { enabled: false },
  },

  session: {
    expiresIn: 60 * 60 * 8, // 8 h
    updateAge: 60 * 60, // renueva con actividad cada 1 h
    // Sin cookie cache: logout y cambios de rol tienen efecto inmediato.
    cookieCache: { enabled: false },
  },

  rateLimit: {
    enabled: true, // también en desarrollo
    storage: "database",
    modelName: "rateLimit",
    window: 60,
    max: 60,
    customRules: {
      // Por IP. El límite por email (5 fallos / 15 min) está en los hooks.
      "/sign-in/email": { window: 15 * 60, max: 10 },
      "/sign-up/email": { window: 60 * 60, max: 5 },
      "/change-password": { window: 15 * 60, max: 5 },
      "/send-verification-email": { window: 15 * 60, max: 5 }, // anti spam de reenvíos
    },
  },

  advanced: {
    useSecureCookies: config.isProd,
    cookiePrefix: "tsx", // no delata el stack ("better-auth.session_token")
    defaultCookieAttributes: {
      httpOnly: true,
      secure: config.isProd,
      sameSite: "lax",
      path: "/",
    },
    // En Vercel x-forwarded-for lo reescribe la plataforma con la IP real del cliente.
    ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    // disableCSRFCheck / disableOriginCheck se dejan en su default (activos).
  },

  // Defensa en profundidad: aunque app.ts ya filtra, Better Auth tampoco los expone.
  disabledPaths: [
    "/sign-in/social",
    "/callback/:id",
    "/link-social",
    "/unlink-account",
    "/list-accounts",
    "/account-info",
    "/get-access-token",
    "/refresh-token",
    "/update-user",
    "/change-email",
    "/delete-user",
    "/delete-user/callback",
    "/request-password-reset",
    "/reset-password",
    "/reset-password/:token",
    "/verify-password",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
    "/update-session",
    "/ok",
    "/error",
  ],

  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-up/email") {
        const parsed = signUpBody.safeParse(ctx.body);
        if (!parsed.success) badInput();
        if (isCommonPassword(parsed.data.password)) {
          throw new APIError("BAD_REQUEST", { message: "Elegí una contraseña menos común" });
        }
        return { context: { body: { ...parsed.data, email: parsed.data.email.toLowerCase() } } };
      }
      if (ctx.path === "/sign-in/email") {
        const parsed = signInBody.safeParse(ctx.body);
        if (!parsed.success) badInput();
        const ip = reqIp(ctx.headers);
        const [byIp, byEmail] = await Promise.all([
          peek(emailIpKey(parsed.data.email, ip)),
          peek(emailKey(parsed.data.email)),
        ]);
        if (byIp >= LOGIN_FAIL_MAX_PER_IP || byEmail >= LOGIN_FAIL_MAX_PER_EMAIL) {
          log("warn", "auth.sign_in_locked", { ip, scope: byIp >= LOGIN_FAIL_MAX_PER_IP ? "email_ip" : "email" });
          throw new APIError("TOO_MANY_REQUESTS", { message: "Demasiados intentos. Probá más tarde." });
        }
        return { context: { body: { ...parsed.data, email: parsed.data.email.trim().toLowerCase() } } };
      }
      if (ctx.path === "/change-password") {
        const parsed = changePasswordBody.safeParse(ctx.body);
        if (!parsed.success) badInput();
        if (isCommonPassword(parsed.data.newPassword)) {
          throw new APIError("BAD_REQUEST", { message: "Elegí una contraseña menos común" });
        }
        // Cambiar la contraseña revoca SIEMPRE el resto de las sesiones.
        return { context: { body: { ...parsed.data, revokeOtherSessions: true } } };
      }
    }),

    after: createAuthMiddleware(async (ctx) => {
      const failed = isAPIError(ctx.context.returned);
      const ip = reqIp(ctx.headers);
      switch (ctx.path) {
        case "/sign-in/email": {
          const email = typeof ctx.body?.email === "string" ? ctx.body.email : "";
          if (failed) {
            const status = (ctx.context.returned as APIError).status;
            if (status !== "TOO_MANY_REQUESTS" && email) {
              await Promise.all([
                hit(emailIpKey(email, ip), LOGIN_FAIL_WINDOW_MS),
                hit(emailKey(email), LOGIN_FAIL_WINDOW_MS),
              ]);
            }
            log("warn", "auth.sign_in_failed", { ip });
          } else {
            log("info", "auth.sign_in_ok", { ip, userId: ctx.context.newSession?.user.id });
          }
          break;
        }
        case "/sign-up/email":
          log(failed ? "warn" : "info", failed ? "auth.sign_up_failed" : "auth.sign_up", { ip });
          break;
        case "/sign-out":
          log("info", "auth.sign_out", { ip });
          break;
        case "/change-password":
          log(failed ? "warn" : "info", failed ? "auth.password_change_failed" : "auth.password_changed", { ip });
          break;
      }
    }),
  },
});

export type Session = typeof auth.$Infer.Session;
