// Logger JSON estructurado a stdout (Vercel Runtime Logs).
// Nunca loguear contraseñas, tokens de sesión, tokens CSRF ni bodies completos.

type Level = "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const SENSITIVE = /pass|token|secret|cookie|authorization|csrf|signature/i;

function clean(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === "string") {
    // Anti log-injection: sin saltos de línea ni caracteres de control, largo acotado.
    return value.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 300);
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) return { name: value.name, message: clean(value.message) };
  if (depth > 2) return "[depth]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => clean(v, depth + 1));
  if (typeof value === "object") {
    const out: Fields = {};
    for (const [k, v] of Object.entries(value as Fields)) {
      out[k] = SENSITIVE.test(k) ? "[redacted]" : clean(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function log(level: Level, event: string, fields: Fields = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...(clean(fields) as Fields) });
  if (level === "error") console.error(line);
  else console.log(line);
}
