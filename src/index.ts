// Entrypoint para Vercel (zero-config Express): el detector exige que este
// archivo importe express, no solo un módulo que a su vez lo importa.
import express from "express";
import { createApp, installProcessHandlers } from "./http.js";

installProcessHandlers();
const app: express.Express = createApp();
export default app;
