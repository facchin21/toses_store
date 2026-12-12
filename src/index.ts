// Entrypoint para Vercel (zero-config Express): exporta la app por default.
// Vercel exige que este archivo importe "express" directamente para detectarlo.
import express from "express";
import { createApp, installProcessHandlers } from "./http.js";

installProcessHandlers();
const app: express.Express = createApp();
export default app;
