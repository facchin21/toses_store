import express, { Router, type Request } from "express";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "../db/client.js";
import { auditLog, orderItems, orders, productImages, products, reviews, user } from "../db/schema.js";
import { HttpError, notFound } from "../lib/errors.js";
import { log } from "../lib/log.js";
import { CATEGORIES, uuidParam } from "../lib/schemas.js";
import { limiters } from "../middleware/rate-limit.js";
import { route } from "../middleware/route.js";
import { validate } from "../middleware/validate.js";
import { MAX_IMAGE_BYTES, reencodeImage } from "./images.js";
import { ADMIN_HTML, ADMIN_JS } from "./page.js";

export const adminRouter = Router();

// Todo /admin pasa por requireAuth + requireRole('admin') (route(..., "admin")).
// Además, un catch-all al final del router asegura que nada bajo /admin quede abierto.

const productCreate = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).default(""),
    category: z.enum(CATEGORIES),
    priceCents: z.number().int().min(1).max(100_000_000),
    stock: z.number().int().min(0).max(1_000_000),
  })
  .strict();
const productPatch = productCreate.partial().extend({ active: z.boolean().optional() }).strict();
const pageQuery = z.object({ page: z.coerce.number().int().min(1).max(1000).optional() }).strict();
const orderStatusBody = z.object({ status: z.enum(["shipped", "cancelled"]) }).strict();

// Máquina de estados: solo transiciones válidas.
const TRANSITIONS: Record<string, string[]> = {
  pending_payment: ["cancelled"],
  paid: ["shipped"],
};

async function audit(
  q: Tx | typeof db,
  req: Request,
  action: string,
  entity: string,
  entityId: string | null,
  before: unknown,
  after: unknown,
) {
  await q.insert(auditLog).values({
    actorUserId: req.user!.id,
    action,
    entity,
    entityId,
    before: before ?? null,
    after: after ?? null,
    ip: req.ip?.slice(0, 64) ?? null,
  });
  log("info", `admin.${action}`, { actor: req.user!.id, entity, entityId });
}

const adminProductFields = {
  id: products.id,
  name: products.name,
  description: products.description,
  category: products.category,
  priceCents: products.priceCents,
  stock: products.stock,
  imageId: products.imageId,
  active: products.active,
  updatedAt: products.updatedAt,
};

// --- UI del panel (servida solo a admins) ------------------------------------
route(adminRouter, "get", "/admin", "admin", (_req, res) => {
  res.type("html").send(ADMIN_HTML);
});
route(adminRouter, "get", "/admin/app.js", "admin", (_req, res) => {
  res.type("application/javascript").send(ADMIN_JS);
});

// --- Productos ---------------------------------------------------------------
route(adminRouter, "get", "/admin/api/products", "admin", limiters.admin, async (req, res) => {
  const { page = 1 } = validate(pageQuery, req.query);
  const items = await db
    .select(adminProductFields)
    .from(products)
    .orderBy(desc(products.createdAt), products.id)
    .limit(50)
    .offset((page - 1) * 50);
  res.json({ items, page });
});

route(adminRouter, "post", "/admin/api/products", "admin", limiters.admin, async (req, res) => {
  const body = validate(productCreate, req.body);
  const created = await db.transaction(async (tx) => {
    const [p] = await tx.insert(products).values(body).returning(adminProductFields);
    await audit(tx, req, "product_create", "product", p!.id, null, body);
    return p!;
  });
  res.status(201).json(created);
});

route(adminRouter, "patch", "/admin/api/products/:id", "admin", limiters.admin, async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const body = validate(productPatch, req.body);
  if (Object.keys(body).length === 0) throw new HttpError(400, "Nada para actualizar");
  const updated = await db.transaction(async (tx) => {
    const [before] = await tx.select(adminProductFields).from(products).where(eq(products.id, id)).for("update");
    if (!before) throw notFound();
    const [after] = await tx
      .update(products)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(products.id, id))
      .returning(adminProductFields);
    const changedBefore = Object.fromEntries(Object.keys(body).map((k) => [k, before[k as keyof typeof before]]));
    const action = body.priceCents !== undefined && body.priceCents !== before.priceCents ? "product_price_change" : "product_update";
    await audit(tx, req, action, "product", id, changedBefore, body);
    return after!;
  });
  res.json(updated);
});

// Baja = soft delete: las órdenes históricas siguen referenciando el producto.
route(adminRouter, "delete", "/admin/api/products/:id", "admin", limiters.admin, async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(products)
      .set({ active: false, updatedAt: new Date() })
      .where(eq(products.id, id))
      .returning({ id: products.id });
    if (!row) throw notFound();
    await audit(tx, req, "product_deactivate", "product", id, { active: true }, { active: false });
  });
  res.json({ ok: true });
});

// Upload: el body crudo (una imagen por request, máx 2 MB). El Content-Type del cliente no se usa.
route(
  adminRouter,
  "put",
  "/admin/api/products/:id/image",
  "admin",
  limiters.admin,
  express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }),
  async (req, res) => {
    const { id } = validate(uuidParam, req.params);
    const webp = await reencodeImage(req.body);
    const imageId = await db.transaction(async (tx) => {
      const [p] = await tx.select({ imageId: products.imageId }).from(products).where(eq(products.id, id)).for("update");
      if (!p) throw notFound();
      const [img] = await tx.insert(productImages).values({ mime: "image/webp", data: webp }).returning({ id: productImages.id });
      await tx.update(products).set({ imageId: img!.id, updatedAt: new Date() }).where(eq(products.id, id));
      if (p.imageId) await tx.delete(productImages).where(eq(productImages.id, p.imageId));
      await audit(tx, req, "product_image", "product", id, { imageId: p.imageId }, { imageId: img!.id, bytes: webp.length });
      return img!.id;
    });
    res.json({ imageId });
  },
);

// --- Pedidos -----------------------------------------------------------------
route(adminRouter, "get", "/admin/api/orders", "admin", limiters.admin, async (req, res) => {
  const { page = 1 } = validate(pageQuery, req.query);
  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      totalCents: orders.totalCents,
      discountCents: orders.discountCents,
      couponCode: orders.couponCode,
      createdAt: orders.createdAt,
      paidAt: orders.paidAt,
      shippingAddress: orders.shippingAddress,
      customerEmail: user.email,
      customerName: user.name,
      items: sql<number>`(select coalesce(sum(${orderItems.quantity}),0)::int from ${orderItems} where ${orderItems.orderId} = ${orders.id})`,
    })
    .from(orders)
    .innerJoin(user, eq(user.id, orders.userId))
    .orderBy(desc(orders.createdAt))
    .limit(50)
    .offset((page - 1) * 50);
  res.json({ items: rows, page });
});

route(adminRouter, "patch", "/admin/api/orders/:id/status", "admin", limiters.admin, async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  const { status } = validate(orderStatusBody, req.body);
  await db.transaction(async (tx) => {
    const [o] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, id)).for("update");
    if (!o) throw notFound();
    if (!TRANSITIONS[o.status]?.includes(status)) throw new HttpError(409, "Transición de estado inválida");
    if (status === "cancelled") {
      // Libera stock y cupón reservados.
      await tx.execute(sql`
        update products p set stock = p.stock + oi.quantity, updated_at = now()
        from order_items oi where oi.order_id = ${id} and p.id = oi.product_id`);
      await tx.execute(sql`
        update coupons set used_count = greatest(used_count - 1, 0)
        where id = (select coupon_id from orders where id = ${id})`);
    }
    await tx.update(orders).set({ status, updatedAt: new Date() }).where(and(eq(orders.id, id), eq(orders.status, o.status)));
    await audit(tx, req, "order_status", "order", id, { status: o.status }, { status });
  });
  res.json({ ok: true });
});

// --- Moderación de reseñas ---------------------------------------------------
route(adminRouter, "delete", "/admin/api/reviews/:id", "admin", limiters.admin, async (req, res) => {
  const { id } = validate(uuidParam, req.params);
  await db.transaction(async (tx) => {
    const [r] = await tx.delete(reviews).where(eq(reviews.id, id)).returning();
    if (!r) throw notFound();
    await audit(tx, req, "review_delete", "review", id, { rating: r.rating, text: r.text, userId: r.userId }, null);
  });
  res.json({ ok: true });
});

// Cualquier otra cosa bajo /admin: misma barrera (401/403) y luego 404.
route(adminRouter, "get", "/admin/*splat", "admin", (_req, res) => res.status(404).json({ error: "No encontrado" }));
for (const m of ["post", "put", "patch", "delete"] as const) {
  route(adminRouter, m, "/admin/*splat", "admin", (_req, res) => res.status(404).json({ error: "No encontrado" }));
}
