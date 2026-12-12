import { ipKeyGenerator, rateLimit, type Options, type Store, type ClientRateLimitInfo } from "express-rate-limit";
import type { Request } from "express";
import { pool } from "../db/client.js";
import { log } from "../lib/log.js";

/**
 * Store de express-rate-limit persistido en Postgres: en Vercel hay varias
 * instancias en paralelo, un store en memoria no limitaría nada.
 */
export class PgStore implements Store {
  windowMs = 60_000;
  prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  init(options: Options): void {
    this.windowMs = options.windowMs;
  }
  async increment(key: string): Promise<ClientRateLimitInfo> {
    return hit(`${this.prefix}:${key}`, this.windowMs);
  }
  async decrement(key: string): Promise<void> {
    await pool.query("update app_rate_limits set hits = greatest(hits - 1, 0) where key = $1", [`${this.prefix}:${key}`]);
  }
  async resetKey(key: string): Promise<void> {
    await pool.query("delete from app_rate_limits where key = $1", [`${this.prefix}:${key}`]);
  }
}

/** Incrementa atómicamente un contador con ventana fija. */
export async function hit(key: string, windowMs: number): Promise<ClientRateLimitInfo> {
  const { rows } = await pool.query<{ hits: number; reset_at: Date }>(
    `insert into app_rate_limits (key, hits, reset_at)
     values ($1, 1, now() + ($2::int * interval '1 millisecond'))
     on conflict (key) do update set
       hits = case when app_rate_limits.reset_at <= now() then 1 else app_rate_limits.hits + 1 end,
       reset_at = case when app_rate_limits.reset_at <= now() then excluded.reset_at else app_rate_limits.reset_at end
     returning hits, reset_at`,
    [key, windowMs],
  );
  const row = rows[0]!;
  return { totalHits: row.hits, resetTime: row.reset_at };
}

export async function peek(key: string): Promise<number> {
  const { rows } = await pool.query<{ hits: number }>(
    "select hits from app_rate_limits where key = $1 and reset_at > now()",
    [key],
  );
  return rows[0]?.hits ?? 0;
}

function make(name: string, windowMs: number, limit: number, keyBy: "ip" | "user" = "ip") {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    store: new PgStore(name),
    // Por usuario cuando hay sesión (requireAuth corre antes); si no, por IP.
    keyGenerator: (req: Request) =>
      keyBy === "user" && req.user ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? "0.0.0.0")}`,
    // Fail closed: si la DB del rate limit falla, se rechaza.
    passOnStoreError: false,
    handler: (req, res) => {
      log("warn", "rate_limited", { limiter: name, path: req.path, ip: req.ip, userId: req.user?.id });
      res.status(429).json({ error: "Demasiadas solicitudes. Probá más tarde." });
    },
  });
}

const MIN = 60_000;
export const limiters = {
  global: make("global", 15 * MIN, 300),
  search: make("search", MIN, 60),
  coupon: make("coupon", 15 * MIN, 10, "user"),
  review: make("review", 60 * MIN, 5, "user"),
  webhook: make("webhook", MIN, 60),
  checkout: make("checkout", 15 * MIN, 10, "user"),
  // Por IP además de por usuario: frena el ciclado de cuentas descartables para
  // renovar el presupuesto de checkout (bypass del rate-limit del informe).
  checkoutIp: make("checkout-ip", 15 * MIN, 20),
  admin: make("admin", 15 * MIN, 300, "user"),
};
