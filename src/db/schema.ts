import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
const ts = (name: string) => timestamp(name, { withTimezone: true });

// ---------------------------------------------------------------------------
// Better Auth (core schema v1.7). Las claves JS son los nombres de campo que
// espera Better Auth; las columnas en la DB van en snake_case.
// ---------------------------------------------------------------------------
export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    role: text("role").notNull().default("customer"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("user_role_chk", sql`${t.role} in ('customer','admin')`)],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: ts("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: ts("access_token_expires_at"),
  refreshTokenExpiresAt: ts("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

// ---------------------------------------------------------------------------
// Rate limit de nuestras rutas (express-rate-limit con store en Postgres)
// ---------------------------------------------------------------------------
export const appRateLimits = pgTable("app_rate_limits", {
  key: text("key").primaryKey(),
  hits: integer("hits").notNull(),
  resetAt: ts("reset_at").notNull(),
});

// ---------------------------------------------------------------------------
// Dominio
// ---------------------------------------------------------------------------
export const addresses = pgTable("addresses", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  street: varchar("street", { length: 120 }).notNull(),
  number: varchar("number", { length: 20 }).notNull(),
  unit: varchar("unit", { length: 20 }),
  city: varchar("city", { length: 80 }).notNull(),
  province: varchar("province", { length: 80 }).notNull(),
  postalCode: varchar("postal_code", { length: 12 }).notNull(),
  country: varchar("country", { length: 60 }).notNull(),
  phone: varchar("phone", { length: 25 }).notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const productImages = pgTable("product_images", {
  id: uuid("id").primaryKey().defaultRandom(),
  mime: text("mime").notNull(),
  data: bytea("data").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 120 }).notNull(),
    description: varchar("description", { length: 2000 }).notNull().default(""),
    category: varchar("category", { length: 40 }).notNull(),
    priceCents: integer("price_cents").notNull(),
    stock: integer("stock").notNull(),
    imageId: uuid("image_id").references(() => productImages.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("products_price_chk", sql`${t.priceCents} > 0 and ${t.priceCents} <= 100000000`),
    check("products_stock_chk", sql`${t.stock} >= 0`),
    index("products_category_idx").on(t.category),
  ],
);

export const coupons = pgTable(
  "coupons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: varchar("code", { length: 32 }).notNull().unique(),
    type: text("type").notNull(),
    value: integer("value").notNull(),
    active: boolean("active").notNull().default(true),
    startsAt: ts("starts_at"),
    expiresAt: ts("expires_at"),
    maxUses: integer("max_uses"),
    usedCount: integer("used_count").notNull().default(0),
    maxUsesPerUser: integer("max_uses_per_user").notNull().default(1),
    minSubtotalCents: integer("min_subtotal_cents").notNull().default(0),
  },
  (t) => [
    check("coupons_type_chk", sql`${t.type} in ('percent','fixed')`),
    check(
      "coupons_value_chk",
      sql`(${t.type} = 'percent' and ${t.value} between 1 and 100) or (${t.type} = 'fixed' and ${t.value} > 0)`,
    ),
    check("coupons_used_chk", sql`${t.usedCount} >= 0 and (${t.maxUses} is null or ${t.usedCount} <= ${t.maxUses})`),
    check("coupons_code_upper_chk", sql`${t.code} = upper(${t.code})`),
  ],
);

export const carts = pgTable("carts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  couponId: uuid("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    quantity: integer("quantity").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cartId, t.productId] }),
    check("cart_items_qty_chk", sql`${t.quantity} between 1 and 99`),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    status: text("status").notNull().default("pending_payment"),
    subtotalCents: integer("subtotal_cents").notNull(),
    discountCents: integer("discount_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    currency: text("currency").notNull().default("ARS"),
    couponId: uuid("coupon_id").references(() => coupons.id),
    couponCode: varchar("coupon_code", { length: 32 }),
    shippingAddress: jsonb("shipping_address").notNull(),
    mpOrderId: text("mp_order_id").unique(),
    mpPaymentId: text("mp_payment_id").unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    paidAt: ts("paid_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("orders_status_chk", sql`${t.status} in ('pending_payment','paid','shipped','cancelled','expired')`),
    check("orders_amounts_chk", sql`${t.subtotalCents} > 0 and ${t.discountCents} >= 0 and ${t.totalCents} >= 0 and ${t.totalCents} = ${t.subtotalCents} - ${t.discountCents}`),
    check("orders_currency_chk", sql`${t.currency} = 'ARS'`),
    index("orders_user_idx").on(t.userId, t.createdAt),
    index("orders_status_idx").on(t.status, t.createdAt),
    // Un solo pago pendiente por usuario: impide crear múltiples órdenes
    // pendientes que reservan stock sin pagar (DoS por checkouts concurrentes
    // o repetidos). Garantía a nivel DB, atómica frente a inserts concurrentes.
    uniqueIndex("orders_one_pending_per_user_uq")
      .on(t.userId)
      .where(sql`${t.status} = 'pending_payment'`),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    nameSnapshot: varchar("name_snapshot", { length: 120 }).notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.productId] }),
    check("order_items_qty_chk", sql`${t.quantity} between 1 and 99`),
    check("order_items_price_chk", sql`${t.unitPriceCents} > 0`),
  ],
);

export const paymentEvents = pgTable(
  "payment_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mpRequestId: varchar("mp_request_id", { length: 100 }),
    dataId: varchar("data_id", { length: 100 }),
    signatureValid: boolean("signature_valid").notNull(),
    processed: boolean("processed").notNull().default(false),
    outcome: varchar("outcome", { length: 60 }),
    receivedAt: ts("received_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("payment_events_req_uq").on(t.mpRequestId).where(sql`${t.signatureValid}`)],
);

export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    rating: integer("rating").notNull(),
    text: varchar("text", { length: 1000 }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("reviews_user_product_uq").on(t.userId, t.productId),
    check("reviews_rating_chk", sql`${t.rating} between 1 and 5`),
    check("reviews_text_chk", sql`char_length(${t.text}) between 1 and 1000`),
  ],
);

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorUserId: text("actor_user_id").notNull(),
  action: varchar("action", { length: 60 }).notNull(),
  entity: varchar("entity", { length: 40 }).notNull(),
  entityId: varchar("entity_id", { length: 64 }),
  before: jsonb("before"),
  after: jsonb("after"),
  ip: varchar("ip", { length: 64 }),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const authSchema = { user, session, account, verification, rateLimit };
