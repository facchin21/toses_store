// Servidor local. En Vercel los estáticos los sirve la CDN desde /public
// (con los headers de vercel.json); acá se sirven con express.static.
import "./load-env.js";
import express from "express";
import { createApp, installProcessHandlers } from "./http.js";

installProcessHandlers();
const app = createApp({ beforeNotFound: express.static("public", { index: "index.html", dotfiles: "deny" }) });
const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Toses Store en http://localhost:${port}`));
