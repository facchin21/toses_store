// Carga .env SOLO en local (Node >= 22 trae process.loadEnvFile). En Vercel no existe .env.
import { existsSync } from "node:fs";
if (!process.env.VERCEL && existsSync(".env")) process.loadEnvFile(".env");
