import { crc32, deflateSync } from "node:zlib";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import request from "supertest";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ADDRESS, newUser, nextIp, ORIGIN, seedProducts, signWebhook, type TestUser } from "./helpers.js";

// Mercado Pago mockeado: los tests no salen a internet.
const mp = vi.hoisted(() => ({ orders: new Map<string, Record<string, unknown>>(), seq: 0 }));
vi.mock("../src/payments/mp.js", async (orig) => {
  const real = await orig<typeof import("../src/payments/mp.js")>();
  return {
    ...real,
    createMpOrder: vi.fn(async ({ orderId, totalCents }: { orderId: string; totalCents: number }) => {
      const id = `ORDTST${String(++mp.seq).padStart(26, "0")}`;
      const amount = (totalCents / 100).toFixed(2);
      mp.orders.set(id, { id, external_reference: orderId, status: "created", status_detail: "created", total_amount: amount, total_paid_amount: "0.00", currency: "ARS" });
      return { mpOrderId: id, checkoutUrl: `https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=${id}` };
    }),
    getMpOrder: vi.fn(async (id: string) => {
      const o = mp.orders.get(id);
      if (!o) throw new Error("not found");
      return o;
    }),
  };
});

const { createApp } = await import("../src/http.js");
const { db, pool } = await import("../src/db/client.js");
const schema = await import("../src/db/schema.js");
const app = createApp();
const SECRET = process.env.MP_WEBHOOK_SECRET!;

let products: { id: string; priceCents: number }[];
let alice: TestUser;
let bob: TestUser;

/** Simula que el comprador pagó en MP (el estado vive "en MP", no en nuestro body). */
function mpMarkPaid(mpOrderId: string, override: Record<string, unknown> = {}) {
  const o = mp.orders.get(mpOrderId)!;
  Object.assign(o, { status: "processed", status_detail: "accredited", total_paid_amount: o.total_amount, transactions: { payments: [{ id: `PAY${mpOrderId}` }] } }, override);
}

function sendWebhook(dataId: string, opts: { requestId?: string; signature?: string | null; type?: string } = {}) {
  const requestId = opts.requestId ?? crypto.randomUUID();
  const req = request(app)
    .post(`/webhooks/mercadopago?data.id=${encodeURIComponent(dataId)}&type=${opts.type ?? "order"}`)
    .set("X-Forwarded-For", nextIp())
    .set("x-request-id", requestId)
    .send({ action: "order.processed", data: { id: dataId, status: "processed", total_paid_amount: "999999" } });
  const sig = opts.signature === undefined ? signWebhook(dataId, requestId, SECRET) : opts.signature;
  if (sig !== null) req.set("x-signature", sig);
  return req;
}

async function checkout(u: TestUser, items: Array<[number, number]>, coupon?: string) {
  await u.agent.put("/me/address").set(u.h()).send(ADDRESS).expect(200);
  for (const [i, q] of items) await u.agent.post("/me/cart/items").set(u.h()).send({ productId: products[i]!.id, quantity: q }).expect(201);
  if (coupon) await u.agent.post("/me/cart/coupon").set(u.h()).send({ code: coupon }).expect(200);
  const res = await u.agent.post("/me/checkout").set(u.h()).send({});
  expect(res.status).toBe(201);
  const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, res.body.orderId));
  return o!;
}

beforeAll(async () => {
  products = await seedProducts();
  alice = await newUser(app);
  bob = await newUser(app);
});

describe("1. SQL injection", () => {
  it.each(["' OR '1'='1", "'; DROP TABLE users;--", "%", "_"])("search=%s no rompe ni filtra de más", async (term) => {
    const r = await request(app).get("/products").query({ search: term }).set("X-Forwarded-For", nextIp());
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeLessThanOrEqual(1);
  });
  it("comodines de LIKE se buscan literales", async () => {
    const r = await request(app).get("/products").query({ search: "100%_esp" }).set("X-Forwarded-For", nextIp());
    expect(r.body.items).toHaveLength(1);
  });
  it.each(["price;DROP TABLE products", "name desc", "1"])("sort=%s => 400", async (sort) => {
    const r = await request(app).get("/products").query({ sort }).set("X-Forwarded-For", nextIp());
    expect(r.status).toBe(400);
  });
  it("paginación con tope", async () => {
    expect((await request(app).get("/products?page=100000").set("X-Forwarded-For", nextIp())).status).toBe(400);
  });
});

describe("2/3. XSS", () => {
  const payloads = ["<script>alert(1)</script>", '"><img src=x onerror=alert(1)>'];
  it("reseña con payload se guarda y devuelve como texto literal (JSON)", async () => {
    const r = await alice.agent.post(`/products/${products[0]!.id}/reviews`).set(alice.h()).send({ rating: 5, text: payloads[1] });
    expect(r.status).toBe(201);
    const list = await request(app).get(`/products/${products[0]!.id}/reviews`).set("X-Forwarded-For", nextIp());
    expect(list.headers["content-type"]).toMatch(/application\/json/);
    expect(list.body.items[0].text).toBe(payloads[1]);
    expect(JSON.stringify(list.body)).not.toContain(alice.email); // nunca el email del autor
  });
  it("dirección con payload se guarda tal cual", async () => {
    const r = await alice.agent.put("/me/address").set(alice.h()).send({ ...ADDRESS, street: payloads[0] });
    expect(r.status).toBe(200);
    expect(r.body.address.street).toBe(payloads[0]);
  });
  it("el frontend no usa sinks peligrosos (innerHTML, eval, document.write...)", () => {
    const files = readdirSync("public/assets").filter((f) => f.endsWith(".js")).map((f) => join("public/assets", f));
    files.push("src/admin/page.ts");
    const banned = /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|dangerouslySetInnerHTML|javascript:/;
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(banned);
    for (const f of readdirSync("public").filter((x) => x.endsWith(".html"))) {
      expect(readFileSync(join("public", f), "utf8"), f).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/); // sin scripts inline
    }
  });
});

describe("4. CSRF", () => {
  const body = () => ({ productId: products[1]!.id, quantity: 1 });
  it("sin token => 403", async () => {
    const r = await alice.agent.post("/me/cart/items").set({ Origin: ORIGIN, "X-Forwarded-For": alice.ip }).send(body());
    expect(r.status).toBe(403);
  });
  it("token válido pero Origin ajeno => 403", async () => {
    const r = await alice.agent.post("/me/cart/items").set(alice.h({ Origin: "https://evil.example" })).send(body());
    expect(r.status).toBe(403);
  });
  it("Sec-Fetch-Site: cross-site => 403", async () => {
    const r = await alice.agent.post("/me/cart/items").set(alice.h({ "Sec-Fetch-Site": "cross-site" })).send(body());
    expect(r.status).toBe(403);
  });
  it("token de otro usuario => 403", async () => {
    const r = await alice.agent.post("/me/cart/items").set(alice.h({ "X-CSRF-Token": bob.csrf })).send(body());
    expect(r.status).toBe(403);
  });
  it("sign-in a Better Auth desde otro origen => rechazado", async () => {
    const r = await request(app).post("/api/auth/sign-in/email").set({ Origin: "https://evil.example", "X-Forwarded-For": nextIp() })
      .send({ email: alice.email, password: alice.password });
    expect(r.status).toBe(403);
  });
  it("sin CORS: no hay Access-Control-Allow-Origin", async () => {
    const r = await request(app).get("/products").set({ Origin: "https://evil.example", "X-Forwarded-For": nextIp() });
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("5. IDOR", () => {
  it("B no ve el pedido de A (404) ni puede tocar su reseña", async () => {
    const order = await checkout(alice, [[2, 1]]);
    expect((await bob.agent.get(`/me/orders/${order.id}`).set("X-Forwarded-For", bob.ip)).status).toBe(404);
    expect((await alice.agent.get(`/me/orders/${order.id}`).set("X-Forwarded-For", alice.ip)).status).toBe(200);
    const [rev] = await db.select().from(schema.reviews).limit(1);
    expect((await bob.agent.delete(`/me/reviews/${rev!.id}`).set(bob.h())).status).toBe(404);
    expect((await bob.agent.patch(`/me/reviews/${rev!.id}`).set(bob.h()).send({ rating: 1, text: "x" })).status).toBe(404);
  });
  it("no existen rutas por userId", async () => {
    expect((await bob.agent.get(`/users/whatever/orders`).set("X-Forwarded-For", bob.ip)).status).toBe(404);
  });
});

describe("6. Escalada de privilegios", () => {
  it('registro con "role":"admin" => rechazado', async () => {
    const r = await request(app).post("/api/auth/sign-up/email").set({ Origin: ORIGIN, "X-Forwarded-For": nextIp() })
      .send({ email: "evil@test.local", password: "Correct-Horse-Battery-9", name: "x", role: "admin" });
    expect(r.status).toBe(400);
    const rows = await db.select().from(schema.user).where(eq(schema.user.email, "evil@test.local"));
    expect(rows).toHaveLength(0);
  });
  it("usuario recién registrado es customer", async () => {
    const [u] = await db.select().from(schema.user).where(eq(schema.user.email, alice.email));
    expect(u!.role).toBe("customer");
  });
  it("cliente => 403 en todo /admin", async () => {
    for (const [m, p] of [["get", "/admin"], ["get", "/admin/api/products"], ["get", "/admin/api/orders"], ["get", "/admin/cualquier-cosa"]] as const) {
      expect((await alice.agent[m](p).set("X-Forwarded-For", alice.ip)).status, p).toBe(403);
    }
    const r = await alice.agent.post("/admin/api/products").set(alice.h()).send({ name: "x", category: "ropa", priceCents: 1, stock: 1 });
    expect(r.status).toBe(403);
  });
  it("perfil: campos extra (role, email) => 400", async () => {
    expect((await alice.agent.put("/me/address").set(alice.h()).send({ ...ADDRESS, role: "admin" })).status).toBe(400);
  });
  it("el 4.º registro desde la misma IP en una hora => 429", async () => {
    const ip = nextIp();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await request(app).post("/api/auth/sign-up/email").set({ Origin: ORIGIN, "X-Forwarded-For": ip }).send({
        email: `reg${i}.${Date.now()}@test.local`,
        password: "Correct-Horse-Battery-9",
        name: "Tester",
      });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses[3]).toBe(429);
  });
  it("endpoints de Better Auth no usados => 404", async () => {
    for (const p of ["/api/auth/update-user", "/api/auth/list-sessions", "/api/auth/sign-in/social", "/api/auth/reset-password"]) {
      expect((await alice.agent.post(p).set(alice.h()).send({ role: "admin", name: "x" })).status, p).toBe(404);
    }
  });
});

describe("7. Manipulación de precios y cantidades", () => {
  it("price/total en el body => 400", async () => {
    const r = await bob.agent.post("/me/cart/items").set(bob.h()).send({ productId: products[0]!.id, quantity: 1, price: 1 });
    expect(r.status).toBe(400);
    expect((await bob.agent.post("/me/checkout").set(bob.h()).send({ total: 1 })).status).toBe(400);
  });
  it.each([-5, 0, 1.5, 1e9, "2", null])("quantity=%s => 400", async (quantity) => {
    const r = await bob.agent.post("/me/cart/items").set(bob.h()).send({ productId: products[0]!.id, quantity });
    expect(r.status).toBe(400);
  });
  it("cantidad mayor al stock => 400", async () => {
    expect((await bob.agent.post("/me/cart/items").set(bob.h()).send({ productId: products[0]!.id, quantity: 6 })).status).toBe(400);
  });
  it("el total lo calcula el servidor con precios de la DB", async () => {
    const r = await bob.agent.post("/me/cart/items").set(bob.h()).send({ productId: products[4]!.id, quantity: 2 });
    expect(r.status).toBe(201);
    expect(r.body.subtotalCents).toBe(products[4]!.priceCents * 2);
    await bob.agent.delete(`/me/cart/items/${products[4]!.id}`).set(bob.h()).expect(200);
  });
});

describe("8. Cupones", () => {
  it("inválido y vencido => mismo error genérico", async () => {
    const carol = await newUser(app);
    await carol.agent.post("/me/cart/items").set(carol.h()).send({ productId: products[5]!.id, quantity: 1 }).expect(201);
    const a = await carol.agent.post("/me/cart/coupon").set(carol.h()).send({ code: "NOEXISTE" });
    const b = await carol.agent.post("/me/cart/coupon").set(carol.h()).send({ code: "vencido" });
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(a.body.error).toBe(b.body.error);
    const ok = await carol.agent.post("/me/cart/coupon").set(carol.h()).send({ code: "valido10" });
    expect(ok.status).toBe(200);
    expect(ok.body.discountCents).toBe(Math.floor(products[5]!.priceCents / 10));
    // discount enviado por el cliente => 400
    expect((await carol.agent.post("/me/cart/coupon").set(carol.h()).send({ code: "VALIDO10", discount: 100 })).status).toBe(400);
  });
  it("total nunca negativo", async () => {
    const dan = await newUser(app);
    await dan.agent.post("/me/cart/items").set(dan.h()).send({ productId: products[0]!.id, quantity: 1 }).expect(201);
    const r = await dan.agent.post("/me/cart/coupon").set(dan.h()).send({ code: "GIGANTE" });
    expect(r.body.totalCents).toBe(0);
    expect(r.body.discountCents).toBe(r.body.subtotalCents);
  });
  it("fuerza bruta de cupones => 429", async () => {
    const eve = await newUser(app);
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await eve.agent.post("/me/cart/coupon").set(eve.h()).send({ code: `X${i}` })).status;
    expect(last).toBe(429);
  });
  it("homoglifos, NFKC, ancho cero y code como array => 400", async () => {
    const u = await newUser(app);
    await u.agent.post("/me/cart/items").set(u.h()).send({ productId: products[5]!.id, quantity: 1 }).expect(201);
    const post = (body: unknown) => u.agent.post("/me/cart/coupon").set(u.h()).send(body as object);
    const cyrillicE = `VENCID${"\u0415"}`;
    const fullwidth = `\uFF36ALIDO10`;
    for (const code of [cyrillicE, fullwidth, "VALIDO10\u200b", "VALIDO10\u00a0"]) {
      const r = await post({ code });
      expect(r.status, JSON.stringify(code)).toBe(400);
    }
    expect((await post({ code: ["VALIDO10", "OTRO"] })).status).toBe(400);
    const polluted = await u.agent
      .post("/me/cart/coupon")
      .set(u.h({ "Content-Type": "application/json" }))
      .send('{"code":"VALIDO10","code":["VALIDO10"]}');
    expect(polluted.status).toBe(400);
    const cart = await u.agent.get("/me/cart").set("X-Forwarded-For", u.ip);
    expect(cart.body.coupon).toBeNull();
  });
});

describe("9. Pagos (Mercado Pago)", () => {
  let order: Awaited<ReturnType<typeof checkout>>;
  let pay: TestUser;
  beforeAll(async () => {
    pay = await newUser(app);
    order = await checkout(pay, [[6, 2]], "VALIDO10");
  });
  it("checkout reserva stock y guarda snapshot", async () => {
    expect(order.status).toBe("pending_payment");
    expect(order.totalCents).toBe(order.subtotalCents - order.discountCents);
    const [p] = await db.select().from(schema.products).where(eq(schema.products.id, products[6]!.id));
    expect(p!.stock).toBe(3);
    expect((order.shippingAddress as { street: string }).street).toBe(ADDRESS.street);
  });
  it("webhook sin firma o con firma inválida => 401", async () => {
    expect((await sendWebhook(order.mpOrderId!, { signature: null })).status).toBe(401);
    expect((await sendWebhook(order.mpOrderId!, { signature: "ts=1,v1=deadbeef" })).status).toBe(401);
    expect((await sendWebhook(order.mpOrderId!, { signature: signWebhook(order.mpOrderId!, "r", "otro-secreto") })).status).toBe(401);
  });
  it("firma válida pero vieja (replay) => 401", async () => {
    const rid = crypto.randomUUID();
    const old = signWebhook(order.mpOrderId!, rid, SECRET, Date.now() - 60 * 60_000);
    expect((await sendWebhook(order.mpOrderId!, { requestId: rid, signature: old })).status).toBe(401);
  });
  it("data.id con caracteres raros => 400", async () => {
    expect((await sendWebhook("ORD' OR 1=1--")).status).toBe(400);
    expect((await sendWebhook("../../etc/passwd")).status).toBe(400);
  });
  it("webhook firmado pero MP dice no aprobado => sigue pendiente", async () => {
    expect((await sendWebhook(order.mpOrderId!)).status).toBe(200);
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, order.id));
    expect(o!.status).toBe("pending_payment");
  });
  it("monto distinto en MP => no se marca pagada", async () => {
    mpMarkPaid(order.mpOrderId!, { total_amount: "1.00", total_paid_amount: "1.00" });
    await sendWebhook(order.mpOrderId!).expect(200);
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, order.id));
    expect(o!.status).toBe("pending_payment");
  });
  it("external_reference de otra orden => no se marca pagada", async () => {
    const other = await checkout(await newUser(app), [[7, 1]]);
    mpMarkPaid(other.mpOrderId!, { external_reference: order.id });
    await sendWebhook(other.mpOrderId!).expect(200);
    for (const id of [order.id, other.id]) {
      const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, id));
      expect(o!.status).toBe("pending_payment");
    }
  });
  it("la URL de retorno no cambia estado; refresh-payment consulta a MP", async () => {
    const r = await request(app).get(`/checkout-return.html?order=${order.id}&status=approved&payment_id=1`).set("X-Forwarded-For", nextIp());
    expect([200, 404]).toContain(r.status); // estático: en Vercel lo sirve la CDN
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, order.id));
    expect(o!.status).toBe("pending_payment");
  });
  it("webhook válido + MP aprobado => paid; repetido => idempotente", async () => {
    mp.orders.get(order.mpOrderId!)!.total_amount = (order.totalCents / 100).toFixed(2);
    mpMarkPaid(order.mpOrderId!);
    const rid = crypto.randomUUID();
    await sendWebhook(order.mpOrderId!, { requestId: rid }).expect(200);
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, order.id));
    expect(o!.status).toBe("paid");
    expect(o!.mpPaymentId).toBe(`PAY${order.mpOrderId}`);
    await sendWebhook(order.mpOrderId!, { requestId: rid }).expect(200); // mismo request-id
    await sendWebhook(order.mpOrderId!).expect(200); // otro request-id
    const [again] = await db.select().from(schema.orders).where(eq(schema.orders.id, order.id));
    expect(again!.paidAt!.getTime()).toBe(o!.paidAt!.getTime());
    const cart = await pay.agent.get("/me/cart").set("X-Forwarded-For", pay.ip);
    expect(cart.body.lines).toHaveLength(0); // carrito vaciado
  });
});

describe("10. Sesión (Better Auth)", () => {
  it("cookie HttpOnly + SameSite=Lax con prefijo propio", () => {
    const c = alice.cookies.find((x) => x.includes("session_token"))!;
    expect(c).toMatch(/^tsx\.session_token=/);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=Lax/i);
  });
  it("token nuevo en cada login y logout invalida la cookie vieja", async () => {
    const u = await newUser(app);
    const first = u.cookies.find((x) => x.includes("session_token"))!.split(";")[0]!;
    const again = await request(app).post("/api/auth/sign-in/email").set({ Origin: ORIGIN, "X-Forwarded-For": u.ip }).send({ email: u.email, password: u.password });
    const second = (again.headers["set-cookie"] as unknown as string[]).find((x) => x.includes("session_token"))!.split(";")[0]!;
    expect(second).not.toBe(first);

    expect((await request(app).get("/me/profile").set({ Cookie: first, "X-Forwarded-For": u.ip })).status).toBe(200);
    const out = await request(app).post("/api/auth/sign-out").set({ Cookie: first, Origin: ORIGIN, "X-Forwarded-For": u.ip }).send({});
    expect(out.status).toBe(200);
    expect((await request(app).get("/me/profile").set({ Cookie: first, "X-Forwarded-For": u.ip })).status).toBe(401);
    expect((await request(app).get("/me/profile").set({ Cookie: second, "X-Forwarded-For": u.ip })).status).toBe(200);
  });
  it("cambiar la contraseña revoca las otras sesiones", async () => {
    const u = await newUser(app);
    const other = await request(app).post("/api/auth/sign-in/email").set({ Origin: ORIGIN, "X-Forwarded-For": u.ip }).send({ email: u.email, password: u.password });
    const otherCookie = (other.headers["set-cookie"] as unknown as string[]).find((x) => x.includes("session_token"))!.split(";")[0]!;
    const r = await u.agent.post("/api/auth/change-password").set({ Origin: ORIGIN, "X-Forwarded-For": u.ip })
      .send({ currentPassword: u.password, newPassword: "Another-Long-Passphrase-7", revokeOtherSessions: false });
    expect(r.status).toBe(200);
    expect((await request(app).get("/me/profile").set({ Cookie: otherCookie, "X-Forwarded-For": u.ip })).status).toBe(401);
  });
  it("respuestas autenticadas con Cache-Control: no-store", async () => {
    const r = await alice.agent.get("/me/profile").set("X-Forwarded-For", alice.ip);
    expect(r.headers["cache-control"]).toBe("no-store");
  });
});

describe("11. Fuerza bruta de login", () => {
  const tryLogin = (email: string, password: string, ip: string) =>
    request(app).post("/api/auth/sign-in/email").set({ Origin: ORIGIN, "X-Forwarded-For": ip }).send({ email, password });

  it("6.º intento fallido desde la misma IP en 15 min => 429", async () => {
    const u = await newUser(app);
    const ip = nextIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await tryLogin(u.email, "wrong-password-123", ip)).status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);
  });
  it("un atacante no puede dejar afuera a la víctima (anti lockout DoS)", async () => {
    const victim = await newUser(app);
    const attackerIp = nextIp();
    for (let i = 0; i < 6; i++) await tryLogin(victim.email, "wrong-password-123", attackerIp);
    expect((await tryLogin(victim.email, "wrong-password-123", attackerIp)).status).toBe(429);
    expect((await tryLogin(victim.email, victim.password, victim.ip)).status).toBe(200);
  });
  it("fuerza bruta distribuida: 21.º fallo por email (cualquier IP) => 429", async () => {
    const u = await newUser(app);
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await tryLogin(u.email, "wrong-password-123", nextIp())).status);
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses[20]).toBe(429);
    // Bloqueado incluso con la contraseña correcta hasta que venza la ventana.
    expect((await tryLogin(u.email, u.password, nextIp())).status).toBe(429);
  });
  it("email inexistente y contraseña incorrecta => misma respuesta", async () => {
    const ip = nextIp();
    const a = await request(app).post("/api/auth/sign-in/email").set({ Origin: ORIGIN, "X-Forwarded-For": ip }).send({ email: "nadie@test.local", password: "wrong-password-123" });
    const b = await request(app).post("/api/auth/sign-in/email").set({ Origin: ORIGIN, "X-Forwarded-For": ip }).send({ email: bob.email, password: "wrong-password-123" });
    expect(a.status).toBe(b.status);
    expect(a.body).toEqual(b.body);
  });
});

describe("12. Upload de imágenes (admin)", () => {
  let admin: TestUser;
  beforeAll(async () => { admin = await newUser(app, { admin: true }); });
  const put = (buf: Buffer, type = "image/jpeg") =>
    admin.agent.put(`/admin/api/products/${products[8]!.id}/image`).set(admin.h({ "Content-Type": type })).send(buf);

  it(".php renombrado => 400", async () => {
    expect((await put(Buffer.from("<?php system($_GET['c']); ?>"))).status).toBe(400);
  });
  it("SVG con script => 400", async () => {
    expect((await put(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "image/svg+xml")).status).toBe(400);
  });
  it("archivo enorme => 413", async () => {
    expect((await put(Buffer.alloc(3 * 1024 * 1024, 0xff))).status).toBe(413);
  });
  function pngChunk(type: string, data: Buffer) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const typeBuf = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  }
  function craftPng(width: number, height: number, idat: Buffer) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", idat),
      pngChunk("IEND", Buffer.alloc(0)),
    ]);
  }

  it("PNG con IHDR enorme (bomba) o IDAT corrupto/truncado => 400", async () => {
    const bomb = craftPng(20_000, 20_000, deflateSync(Buffer.from([0, 255, 0, 0])));
    const t0 = Date.now();
    const bombRes = await put(bomb, "image/png");
    expect(bombRes.status).toBe(400);
    expect(bombRes.body.error).toBe("Imagen inválida");
    expect(Date.now() - t0).toBeLessThan(1_000);
    const corrupt = craftPng(2, 2, Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]));
    expect((await put(corrupt, "image/png")).status).toBe(400);
    const real = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#00ff00" } }).png().toBuffer();
    expect((await put(real.subarray(0, real.length - 24), "image/png")).status).toBe(400);
  });
  it("PNG válido => re-encodeado a WebP y servido con nosniff", async () => {
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const r = await put(png, "image/png");
    expect(r.status).toBe(200);
    const img = await request(app).get(`/images/${r.body.imageId}`).set("X-Forwarded-For", nextIp());
    expect(img.headers["content-type"]).toBe("image/webp");
    expect(img.headers["x-content-type-options"]).toBe("nosniff");
    const [log] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "product_image"));
    expect(log!.actorUserId).toBeTruthy();
  });
  it("admin: CRUD, cambio de precio auditado, soft delete", async () => {
    const c = await admin.agent.post("/admin/api/products").set(admin.h()).send({ name: "Nuevo", category: "ropa", priceCents: 5000, stock: 3 });
    expect(c.status).toBe(201);
    expect((await admin.agent.patch(`/admin/api/products/${c.body.id}`).set(admin.h()).send({ priceCents: 0 })).status).toBe(400);
    expect((await admin.agent.patch(`/admin/api/products/${c.body.id}`).set(admin.h()).send({ priceCents: 7000 })).status).toBe(200);
    expect((await admin.agent.delete(`/admin/api/products/${c.body.id}`).set(admin.h())).status).toBe(200);
    expect((await request(app).get(`/products/${c.body.id}`).set("X-Forwarded-For", nextIp())).status).toBe(404);
    const logs = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, c.body.id));
    expect(logs.map((l) => l.action).sort()).toEqual(["product_create", "product_deactivate", "product_price_change"]);
    const orders = await admin.agent.get("/admin/api/orders").set("X-Forwarded-For", admin.ip);
    expect(orders.body.items.length).toBeGreaterThan(0);
  });
});

describe("13. Headers", () => {
  it("CSP, HSTS, nosniff, frame-ancestors, sin X-Powered-By", async () => {
    const r = await request(app).get("/products").set("X-Forwarded-For", nextIp());
    expect(r.headers["content-security-policy"]).toMatch(/frame-ancestors 'none'/);
    expect(r.headers["content-security-policy"]).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(r.headers["strict-transport-security"]).toMatch(/max-age=31536000; includeSubDomains/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-powered-by"]).toBeUndefined();
  });
  it("errores sin stack ni detalles; rutas desconocidas => 404", async () => {
    const bad = await alice.agent.post("/me/cart/items").set(alice.h({ "Content-Type": "application/json" })).send('{"broken":');
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toMatch(/stack|at .*\.ts/);
    for (const p of ["/.env", "/.git/config", "/swagger", "/graphql", "/debug"]) {
      expect((await request(app).get(p).set("X-Forwarded-For", nextIp())).status, p).toBe(404);
    }
  });
});

describe("14. Concurrencia de checkout y precio", () => {
  async function disposable(stock: number, priceCents: number) {
    const [p] = await db
      .insert(schema.products)
      .values({ name: "Descartable", description: "", category: "hogar", priceCents, stock })
      .returning({ id: schema.products.id });
    return p!.id;
  }
  async function arm(u: TestUser, productId: string, qty: number) {
    await u.agent.put("/me/address").set(u.h()).send(ADDRESS).expect(200);
    await u.agent.post("/me/cart/items").set(u.h()).send({ productId, quantity: qty }).expect(201);
  }
  async function userIdOf(email: string) {
    const [u] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.email, email));
    return u!.id;
  }
  async function pendingOf(email: string) {
    const id = await userIdOf(email);
    return db.select().from(schema.orders).where(eq(schema.orders.userId, id));
  }

  it("ocho checkouts concurrentes reservan una sola unidad y no bloquean a otro cliente", async () => {
    const productId = await disposable(5, 50_000);
    const attacker = await newUser(app);
    await arm(attacker, productId, 1);
    const results = await Promise.all(Array.from({ length: 8 }, () => attacker.agent.post("/me/checkout").set(attacker.h()).send({})));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400 || r.status === 409)).toHaveLength(7);
    const [prod] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(prod!.stock).toBe(4);
    const orders = await pendingOf(attacker.email);
    expect(orders.filter((o) => o.status === "pending_payment")).toHaveLength(1);
    const cart = await attacker.agent.get("/me/cart").set("X-Forwarded-For", attacker.ip);
    expect(cart.body.lines).toHaveLength(0);

    const victim = await newUser(app);
    await arm(victim, productId, 1);
    const bought = await victim.agent.post("/me/checkout").set(victim.h()).send({});
    expect(bought.status).toBe(201);
    const [after] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(after!.stock).toBe(3);
  });

  it("un segundo checkout con el mismo carrito, mientras hay un pending, no reserva más stock", async () => {
    const productId = await disposable(5, 40_000);
    const u = await newUser(app);
    await arm(u, productId, 1);
    expect((await u.agent.post("/me/checkout").set(u.h()).send({})).status).toBe(201);
    await u.agent.post("/me/cart/items").set(u.h()).send({ productId, quantity: 1 }).expect(201);
    const again = await u.agent.post("/me/checkout").set(u.h()).send({});
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("Ya tenés un pedido pendiente de pago");
    const [prod] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(prod!.stock).toBe(4);
  });

  it("un PATCH de cantidad en carrera con el checkout deja una sola orden consistente", async () => {
    const productId = await disposable(20, 80_000);
    const u = await newUser(app);
    await arm(u, productId, 1);
    const [patch, check] = await Promise.all([
      u.agent.patch(`/me/cart/items/${productId}`).set(u.h()).send({ quantity: 4 }),
      u.agent.post("/me/checkout").set(u.h()).send({}),
    ]);
    expect(check.status).toBe(201);
    expect([200, 404]).toContain(patch.status);
    const [item] = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, check.body.orderId));
    expect([1, 4]).toContain(item!.quantity);
    expect(item!.unitPriceCents).toBe(80_000);
    const [prod] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(prod!.stock).toBe(20 - item!.quantity);
    const orders = await pendingOf(u.email);
    expect(orders.filter((o) => o.status === "pending_payment")).toHaveLength(1);
  });

  it("la orden toma el precio commiteado bajo el lock, no uno viejo", async () => {
    const productId = await disposable(5, 100_000);
    const u = await newUser(app);
    await arm(u, productId, 1);
    const client = await pool.connect();
    let committed = false;
    try {
      await client.query("begin");
      await client.query("select id from products where id = $1 for update", [productId]);
      await client.query("update products set price_cents = $2 where id = $1", [productId, 250_000]);
      // .then() dispara el request: si no, supertest no lo envía hasta el await final.
      let settled = false;
      const pending = u.agent.post("/me/checkout").set(u.h()).send({}).then((res) => {
        settled = true;
        return res;
      });
      const started = Date.now();
      let blocked = false;
      while (Date.now() - started < 5_000) {
        const { rows } = await client.query(
          `select 1 from pg_stat_activity
           where datname = current_database() and pid <> pg_backend_pid() and wait_event_type = 'Lock' limit 1`,
        );
        if (rows.length > 0) { blocked = true; break; }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(blocked).toBe(true);
      expect(settled).toBe(false);
      await client.query("commit");
      committed = true;
      const res = await pending;
      expect(res.status).toBe(201);
      const [item] = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, res.body.orderId));
      expect(item!.unitPriceCents).toBe(250_000);
      const [ord] = await db.select().from(schema.orders).where(eq(schema.orders.id, res.body.orderId));
      expect(ord!.totalCents).toBe(250_000);
    } finally {
      if (!committed) await client.query("rollback");
      client.release();
    }
  });

  it("si Mercado Pago falla, vuelve el stock y el carrito", async () => {
    const mpMod = await import("../src/payments/mp.js");
    vi.mocked(mpMod.createMpOrder).mockRejectedValueOnce(new Error("mp down"));
    const productId = await disposable(4, 60_000);
    const u = await newUser(app);
    await arm(u, productId, 2);
    const res = await u.agent.post("/me/checkout").set(u.h()).send({});
    expect(res.status).toBe(502);
    const [prod] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(prod!.stock).toBe(4);
    const cart = await u.agent.get("/me/cart").set("X-Forwarded-For", u.ip);
    expect(cart.body.lines).toEqual([expect.objectContaining({ productId, quantity: 2 })]);
    const orders = await pendingOf(u.email);
    expect(orders.every((o) => o.status === "cancelled")).toBe(true);
  });

  it("una cuenta admin no puede hacer checkout", async () => {
    const productId = await disposable(3, 20_000);
    const admin = await newUser(app, { admin: true });
    await arm(admin, productId, 1);
    const r = await admin.agent.post("/me/checkout").set(admin.h()).send({});
    expect(r.status).toBe(403);
    const [prod] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(prod!.stock).toBe(3);
    expect(await pendingOf(admin.email)).toHaveLength(0);
  });

  it("otra cuenta desde la misma IP no renueva el cupo de checkout", async () => {
    const ip = nextIp();
    const productId = await disposable(30, 30_000);
    const a = await newUser(app, { ip });
    await arm(a, productId, 1);
    const first: number[] = [];
    for (let i = 0; i < 10; i++) first.push((await a.agent.post("/me/checkout").set(a.h()).send({})).status);
    expect(first[0]).toBe(201);
    expect(first.slice(1).every((s) => s === 400 || s === 409)).toBe(true);
    const b = await newUser(app, { ip });
    await arm(b, productId, 1);
    const blocked = await b.agent.post("/me/checkout").set(b.h()).send({});
    expect(blocked.status).toBe(429);
    const [prod] = await db.select().from(schema.products).where(eq(schema.products.id, productId));
    expect(prod!.stock).toBe(29);
  });
});
