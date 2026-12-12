import sharpImport from "sharp";
import { HttpError } from "../lib/errors.js";

interface SharpPipeline {
  metadata(): Promise<{ format?: string }>;
  rotate(): SharpPipeline;
  resize(width: number, height: number, options: { fit: "inside"; withoutEnlargement: true }): SharpPipeline;
  webp(options: { quality: number }): SharpPipeline;
  toBuffer(): Promise<Buffer>;
}

// Misma razón que helmet: el typecheck de Vercel no ve el default como callable.
const sharp = sharpImport as unknown as (
  input: Buffer,
  options: { limitInputPixels: number; failOn: "error"; animated: false },
) => SharpPipeline;

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** Tipo real por magic bytes (no por extensión ni Content-Type). Sin SVG. */
export function sniffImage(buf: Buffer): "jpeg" | "png" | "webp" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

/** Re-encodea a WebP: descarta payloads embebidos y metadatos EXIF, limita dimensiones. */
export async function reencodeImage(buf: unknown): Promise<Buffer> {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, "Imagen requerida");
  if (buf.length > MAX_IMAGE_BYTES) throw new HttpError(413, "Imagen demasiado grande (máx. 2 MB)");
  const kind = sniffImage(buf);
  if (!kind) throw new HttpError(400, "Formato no permitido (JPEG, PNG o WebP)");
  try {
    const img = sharp(buf, { limitInputPixels: 25_000_000, failOn: "error", animated: false });
    const meta = await img.metadata();
    if (meta.format !== kind) throw new Error("formato inconsistente");
    return await img
      .rotate()
      .resize(1200, 1200, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new HttpError(400, "Imagen inválida");
  }
}
