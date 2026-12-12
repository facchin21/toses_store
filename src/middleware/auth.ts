import type { NextFunction, Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth/auth.js";
import { log } from "../lib/log.js";

const ADMIN_SESSION_MAX_MS = 2 * 60 * 60 * 1000; // sesiones de admin: 2 h máximo

/**
 * Resuelve la sesión contra la DB (sin cookie cache) en cada request.
 * El rol sale de la fila del usuario en la DB, nunca de algo que mande el cliente.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  let result;
  try {
    result = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
      query: { disableCookieCache: true },
      returnHeaders: true,
    });
  } catch (err) {
    // Fail closed: cualquier error verificando la sesión = no autenticado.
    log("error", "auth.session_check_error", { requestId: req.requestId, err });
    return res.status(401).json({ error: "No autenticado" });
  }
  // Si Better Auth renovó la sesión (updateAge), propagamos su Set-Cookie.
  for (const c of result.headers?.getSetCookie?.() ?? []) res.append("Set-Cookie", c);

  const data = result.response;
  if (!data?.session || !data.user) {
    log("warn", "access.unauthenticated", { requestId: req.requestId, path: req.path, ip: req.ip });
    return res.status(401).json({ error: "No autenticado" });
  }
  const role = (data.user as { role?: unknown }).role;
  req.user = {
    id: data.user.id,
    email: data.user.email,
    name: data.user.name,
    role: role === "admin" ? "admin" : "customer",
    emailVerified: Boolean((data.user as { emailVerified?: unknown }).emailVerified),
  };
  req.sessionId = data.session.id;
  req.sessionCreatedAt = new Date(data.session.createdAt);
  next();
}

export function requireRole(role: "admin") {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || req.user.role !== role) {
      log("warn", "access.forbidden", { requestId: req.requestId, path: req.path, userId: req.user?.id, ip: req.ip });
      return res.status(403).json({ error: "Prohibido" });
    }
    if (!req.sessionCreatedAt || Date.now() - req.sessionCreatedAt.getTime() > ADMIN_SESSION_MAX_MS) {
      log("info", "access.admin_session_expired", { requestId: req.requestId, userId: req.user.id });
      return res.status(401).json({ error: "Sesión de administrador vencida. Volvé a ingresar." });
    }
    next();
  };
}
