import { z } from "zod";

export const uuidParam = z.object({ id: z.uuid() }).strict();
export const productIdParam = z.object({ productId: z.uuid() }).strict();
export const quantity = z.number().int().min(1).max(99);
export const CATEGORIES = ["ropa", "calzado", "accesorios", "hogar", "tecnologia", "barbijos", "jarabes", "productos bucales"] as const;

/** Escapa los comodines de LIKE (% _ \) para que el término se busque literal. */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}
