import { randomUUID } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import helmetImport from "helmet";

// El typecheck de Vercel resuelve el default de helmet como el módulo, no como
// la función. En runtime el default de ESM es la función.
const helmet = helmetImport as unknown as (options?: {
  contentSecurityPolicy?: { useDefaults?: boolean; directives?: Record<string, Iterable<string>> };
  strictTransportSecurity?: { maxAge?: number; includeSubDomains?: boolean };
  referrerPolicy?: { policy?: string };
  crossOriginOpenerPolicy?: { policy?: string };
  crossOriginResourcePolicy?: { policy?: string };
  frameguard?: { action?: "deny" | "sameorigin" };
  xPoweredBy?: boolean;
}) => RequestHandler;

// La misma política se replica para los archivos estáticos en vercel.json.
export const CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"], // sin inline ni eval: no hay ningún <script> inline en la app
  styleSrc: ["'self'"],
  imgSrc: ["'self'", "data:"],
  connectSrc: ["'self'"],
  fontSrc: ["'self'"],
  frameAncestors: ["'none'"],
  formAction: ["'self'"],
  baseUri: ["'none'"],
  objectSrc: ["'none'"],
  upgradeInsecureRequests: [],
};

export const securityHeaders = helmet({
  contentSecurityPolicy: { useDefaults: false, directives: CSP_DIRECTIVES },
  strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
  referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  crossOriginOpenerPolicy: { policy: "same-origin" },
  crossOriginResourcePolicy: { policy: "same-origin" },
  frameguard: { action: "deny" },
  xPoweredBy: false,
});

export function extraHeaders(req: Request, res: Response, next: NextFunction) {
  req.requestId = randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  );
  next();
}

export function noStore(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  next();
}
