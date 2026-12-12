import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../lib/errors.js";
import { log } from "../lib/log.js";

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: "No encontrado" });
}

// Express identifica el handler de errores por tener 4 parámetros.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) return;
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.publicMessage, requestId: req.requestId });
  }
  const e = err as { type?: string; status?: number };
  if (e?.type === "entity.too.large") return res.status(413).json({ error: "Contenido demasiado grande" });
  if (e?.type === "entity.parse.failed" || e?.type === "encoding.unsupported" || e?.status === 400) {
    return res.status(400).json({ error: "Solicitud inválida" });
  }
  if (e?.status === 415 || e?.type === "charset.unsupported") return res.status(415).json({ error: "Tipo no soportado" });
  // Detalle solo en logs; al cliente, mensaje genérico + requestId.
  log("error", "http.unhandled_error", { requestId: req.requestId, path: req.path, method: req.method, err });
  res.status(500).json({ error: "Error interno", requestId: req.requestId });
}
