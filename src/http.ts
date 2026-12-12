import express, { type Express, type RequestHandler } from "express";
import { toNodeHandler } from "better-auth/node";
import { auth, ALLOWED_AUTH_PATHS } from "./auth/auth.js";
import { adminRouter } from "./admin/routes.js";
import { cartRouter } from "./cart/routes.js";
import { checkoutRouter } from "./checkout/routes.js";
import { ordersRouter } from "./orders/routes.js";
import { webhookRouter } from "./payments/webhook.js";
import { productsRouter } from "./products/routes.js";
import { profileRouter } from "./profile/routes.js";
import { reviewsRouter } from "./reviews/routes.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { limiters } from "./middleware/rate-limit.js";
import { sameOrigin } from "./middleware/csrf.js";
import { noStore, securityHeaders } from "./middleware/security-headers.js";
import { log } from "./lib/log.js";

export function createApp(opts: { beforeNotFound?: RequestHandler } = {}): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("etag", false);
  app.set("query parser", "simple"); // sin objetos anidados en query (?a[b]=c)
  // Detrás del proxy de Vercel (1 salto): req.ip = IP real del cliente.
  if (process.env.VERCEL || process.env.NODE_ENV === "test") app.set("trust proxy", 1);

  app.use(securityHeaders);
  app.use(limiters.global);

  // Better Auth ANTES de express.json(). Solo los endpoints en la allowlist.
  const authHandler = toNodeHandler(auth);
  app.all("/api/auth/*splat", noStore, (req, res) => {
    const sub = req.path.slice("/api/auth".length);
    if (!ALLOWED_AUTH_PATHS.has(sub)) {
      log("warn", "auth.blocked_endpoint", { path: req.path, ip: req.ip });
      return res.status(404).json({ error: "No encontrado" });
    }
    // Better Auth saltea su chequeo de origen si el request no trae cookies
    // (login CSRF). Exigimos Origin/Referer propio + Fetch Metadata en todo POST.
    if (req.method !== "GET" && !sameOrigin(req)) {
      log("warn", "auth.cross_origin_rejected", { path: req.path, ip: req.ip });
      return res.status(403).json({ error: "Solicitud rechazada" });
    }
    return authHandler(req, res);
  });

  // Webhook con su propio parser (16kb) y sin CSRF: se autentica por firma.
  app.use(webhookRouter);

  app.use(express.json({ limit: "100kb", strict: true, type: "application/json" }));

  // En Vercel la CDN sirve /index.html pero no resuelve "/" (lo recibe esta función).
  app.get("/", (_req, res) => res.redirect(302, "/index.html"));

  app.use(productsRouter);
  app.use(reviewsRouter);
  app.use(profileRouter);
  app.use(cartRouter);
  app.use(checkoutRouter);
  app.use(ordersRouter);
  app.use(adminRouter);

  if (opts.beforeNotFound) app.use(opts.beforeNotFound);
  app.use(notFoundHandler); // deny by default
  app.use(errorHandler);
  return app;
}

let handlersInstalled = false;
export function installProcessHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.on("unhandledRejection", (reason) => log("error", "process.unhandled_rejection", { err: reason }));
  process.on("uncaughtException", (err) => {
    log("error", "process.uncaught_exception", { err });
    process.exit(1); // reinicio limpio: la plataforma levanta una instancia nueva
  });
}
