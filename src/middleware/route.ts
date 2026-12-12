import type { RequestHandler, Router } from "express";
import { requireAuth, requireRole } from "./auth.js";
import { csrfProtection } from "./csrf.js";
import { noStore } from "./security-headers.js";

export type Access = "public" | "auth" | "admin";
type Method = "get" | "post" | "put" | "patch" | "delete";

/**
 * Deny by default: toda ruta se registra declarando su nivel de acceso.
 * auth/admin => sesión verificada + Cache-Control: no-store + CSRF en métodos que cambian estado.
 * Lo que no se registra acá cae en el 404 final.
 */
export function route(router: Router, method: Method, path: string, access: Access, ...handlers: RequestHandler[]) {
  const chain: RequestHandler[] = [];
  if (access === "auth" || access === "admin") {
    chain.push(requireAuth, noStore);
    if (access === "admin") chain.push(requireRole("admin"));
    if (method !== "get") chain.push(csrfProtection);
  }
  router[method](path, ...chain, ...handlers);
}
