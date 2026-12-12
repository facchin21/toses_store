// Entrypoint para Vercel (zero-config Express): exporta la app por default.
import { createApp, installProcessHandlers } from "./http.js";

installProcessHandlers();
const app = createApp();
export default app;
