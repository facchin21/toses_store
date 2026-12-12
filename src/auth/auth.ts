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

const LOGIN_FAIL_WINDOW_MS = 15 * 60_000;
const LOGIN_FAIL_MAX = 5;

/** Endpoints de Better Auth que la app usa. Todo lo demás se bloquea (ver app.ts y disabledPaths). */
export const ALLOWED_AUTH_PATHS = new Set([
  "/sign-up/email",
  "/sign-in/email",
  "/sign-out",
  "/get-session",
  "/change-password",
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

const emailKey = (email: string) => `login-fail:${email.trim().toLowerCase()}`;
const reqIp = (headers?: Headers) => headers?.get("x-forwarded-for")?.split(",")[0]?.trim();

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
    requireEmailVerification: false,
    revokeSessionsOnPasswordReset: true,
    password: { hash: hashPassword, verify: verifyPassword },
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
    "/send-verification-email",
    "/verify-email",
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
        const fails = await peek(emailKey(parsed.data.email));
        if (fails >= LOGIN_FAIL_MAX) {
          log("warn", "auth.sign_in_locked", { ip: reqIp(ctx.headers) });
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
            if (status !== "TOO_MANY_REQUESTS" && email) await hit(emailKey(email), LOGIN_FAIL_WINDOW_MS);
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
