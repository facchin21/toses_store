import { Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.js";
import { products, reviews, user } from "../db/schema.js";
import { HttpError, notFound } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { uuidParam } from "../lib/schemas.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";

export const reviewsRouter = Router();

const reviewBody = z
  .object({
    rating: z.number().int().min(1).max(5),
    text: z.string().trim().min(1).max(1000), // texto plano; se escapa al mostrarse
  })
  .strict();

// Público: alias del autor, nunca el email.
route(reviewsRouter, "get", "/products/:id/reviews", "public", async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const rows = await db
    .select({
      id: reviews.id,
      rating: reviews.rating,
      text: reviews.text,
      createdAt: reviews.createdAt,
      author: user.name,
    })
    .from(reviews)
    .innerJoin(user, eq(user.id, reviews.userId))
    .innerJoin(products, eq(products.id, reviews.productId))
    .where(and(eq(reviews.productId, id), eq(products.active, true)))
    .orderBy(desc(reviews.createdAt))
    .limit(100);
  res.json({ items: rows });
});

route(reviewsRouter, "post", "/products/:id/reviews", "auth", limiters.review, async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const body = validate(reviewBody, req.body);
  const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.id, id), eq(products.active, true)));
  if (!p) throw notFound();
  const [row] = await db
    .insert(reviews)
    .values({ productId: id, userId: req.user!.id, rating: body.rating, text: body.text })
    .onConflictDoNothing()
    .returning({ id: reviews.id });
  if (!row) throw new HttpError(409, "Ya dejaste una reseña para este producto");
  log("info", "review.created", { userId: req.user!.id, reviewId: row.id });
  res.status(201).json({ id: row.id });
});

// Editar / borrar: solo el autor. Recurso ajeno => 404.
route(reviewsRouter, "patch", "/me/reviews/:id", "auth", async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const body = validate(reviewBody, req.body);
  const [row] = await db
    .update(reviews)
    .set({ rating: body.rating, text: body.text, updatedAt: new Date() })
    .where(and(eq(reviews.id, id), eq(reviews.userId, req.user!.id)))
    .returning({ id: reviews.id });
  if (!row) throw notFound();
  res.json({ ok: true });
});

route(reviewsRouter, "delete", "/me/reviews/:id", "auth", async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const [row] = await db
    .delete(reviews)
    .where(and(eq(reviews.id, id), eq(reviews.userId, req.user!.id)))
    .returning({ id: reviews.id });
  if (!row) throw notFound();
  res.json({ ok: true });
});

// Para que la UI sepa qué reseñas propias puede editar, sin exponer user_id.
route(reviewsRouter, "get", "/me/reviews", "auth", async (req, res) => {
  const rows = await db
    .select({ id: reviews.id, productId: reviews.productId, rating: reviews.rating, text: reviews.text })
    .from(reviews)
    .where(eq(reviews.userId, req.user!.id))
    .limit(200);
  res.json({ items: rows });
});
