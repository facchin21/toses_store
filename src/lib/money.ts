/** Centavos (entero) -> string con 2 decimales, sin pasar por float. */
export function centsToAmount(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("monto inválido");
  const s = cents.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

/** String decimal ("1000", "1000.5", "1000.50") -> centavos. null si el formato no es estricto. */
export function amountToCents(amount: unknown): number | null {
  if (typeof amount !== "string" || !/^\d{1,15}(\.\d{1,2})?$/.test(amount)) return null;
  const [int, dec = ""] = amount.split(".");
  const cents = Number(int) * 100 + Number(dec.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}
