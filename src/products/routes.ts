import { Router } from "express";
import { and, asc, desc, eq, gte, ilike, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { productImages, products } from "../db/schema.js";
import { notFound } from "../lib/errors.js";
import { CATEGORIES, escapeLike, uuidParam } from "../lib/schemas.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";

export const productsRouter = Router();

const PAGE_SIZE = 12;

// Query strings llegan como string: se coercionan y se acotan.
const listQuery = z
  .object({
    search: z.string().trim().max(80).optional(),
    category: z.enum(CATEGORIES).optional(),
    minPrice: z.coerce.number().int().min(0).max(100_000_000).optional(),
    maxPrice: z.coerce.number().int().min(0).max(100_000_000).optional(),
    sort: z.enum(["price_asc", "price_desc", "name_asc", "newest"]).optional(),
    page: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

// ORDER BY por allowlist: el input elige una clave, nunca se interpola.
const SORTS = {
  price_asc: [asc(products.priceCents), asc(products.id)],
  price_desc: [desc(products.priceCents), asc(products.id)],
  name_asc: [asc(products.name), asc(products.id)],
  newest: [desc(products.createdAt), asc(products.id)],
} as const;

/** Campos públicos: nada de flags internos ni productos inactivos. */
export const publicProductFields = {
  id: products.id,
  name: products.name,
  description: products.description,
  category: products.category,
  priceCents: products.priceCents,
  stock: products.stock,
  imageId: products.imageId,
};

route(productsRouter, "get", "/products", "public", limiters.search, async (req, res) => {
  const q = validate(listQuery, req.query);
  const conds: SQL[] = [eq(products.active, true)];
  if (q.search) conds.push(ilike(products.name, `%${escapeLike(q.search)}%`));
  if (q.category) conds.push(eq(products.category, q.category));
  if (q.minPrice !== undefined) conds.push(gte(products.priceCents, q.minPrice));
  if (q.maxPrice !== undefined) conds.push(lte(products.priceCents, q.maxPrice));
  const page = q.page ?? 1;
  const where = and(...conds);

  const [items, [count]] = await Promise.all([
    db
      .select(publicProductFields)
      .from(products)
      .where(where)
      .orderBy(...SORTS[q.sort ?? "newest"])
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ n: sql<number>`count(*)::int` }).from(products).where(where),
  ]);
  res.json({ items, page, pageSize: PAGE_SIZE, total: count?.n ?? 0, categories: CATEGORIES });
});

route(productsRouter, "get", "/products/:id", "public", async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const [p] = await db
    .select(publicProductFields)
    .from(products)
    .where(and(eq(products.id, id), eq(products.active, true)));
  if (!p) throw notFound();
  res.json(p);
});

// Imágenes re-encodeadas guardadas en Postgres (el filesystem de Vercel es efímero).
route(productsRouter, "get", "/images/:id", "public", async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const [img] = await db
    .select({ data: productImages.data, mime: productImages.mime })
    .from(productImages)
    .where(eq(productImages.id, id));
  if (!img) throw notFound();
  res.setHeader("Content-Type", img.mime); // siempre image/webp, fijado por el servidor
  res.setHeader("Cache-Control", "public, max-age=86400, immutable");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  res.send(img.data);
});
