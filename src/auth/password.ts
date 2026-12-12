import { hash, verify } from "@node-rs/argon2";

const ARGON2ID = 2; // Algorithm.Argon2id (const enum, no importable con isolatedModules)

// argon2id con parámetros OWASP (m=19 MiB, t=2, p=1).
const OPTS = { algorithm: ARGON2ID, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 128;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTS);
}

export async function verifyPassword({ hash: h, password }: { hash: string; password: string }): Promise<boolean> {
  if (password.length > MAX_PASSWORD) return false;
  try {
    return await verify(h, password);
  } catch {
    return false; // hash corrupto o de otro algoritmo: fail closed
  }
}
