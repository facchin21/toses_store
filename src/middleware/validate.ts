import type { z } from "zod";
import { badRequest } from "../lib/errors.js";

/**
 * Valida contra un schema zod y devuelve SOLO el output parseado (nunca el
 * objeto del cliente: evita mass assignment y prototype pollution).
 */
export function validate<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest();
  return r.data;
}
