"use strict";
// Esta página IGNORA los query params de Mercado Pago (status, payment_id...):
// el estado real lo decide el backend (webhook firmado o consulta server-to-server).
(async () => {
  const user = await renderHeader();
  if (!requireLogin(user)) return;
  const app = document.getElementById("app");
  const id = qs("order");
  if (!isUuid(id)) { app.replaceChildren(el("div", { class: "page empty" }, el("h1", { text: "Pedido no encontrado" }))); reveal(document); return; }

  const msg = el("p", { class: "lead", text: "Estamos confirmando tu pago con Mercado Pago…" });
  app.replaceChildren(el("section", { class: "page estado-pago" },
    el("p", { class: "etiqueta", text: "Pago" }),
    el("h1", { text: "Gracias por tu compra" }),
    msg,
    el("p", {}, el("a", { class: "btn", href: "/order.html?id=" + id, text: "Ver el pedido" }))));
  reveal(document);

  for (let attempt = 0; attempt < 8; attempt++) {
    let status;
    try {
      status = attempt % 2 === 0
        ? (await Store.post("/me/orders/" + id + "/refresh-payment", {})).status
        : (await Store.get("/me/orders/" + id)).status;
    } catch (e) { msg.textContent = e.status === 404 ? "Pedido no encontrado." : "No pudimos consultar el estado."; return; }
    if (status === "paid" || status === "shipped") { msg.textContent = "¡Pago confirmado! Tu pedido está en preparación."; return; }
    if (status === "cancelled" || status === "expired") { msg.textContent = "El pedido no se pagó (" + STATUS[status] + ")."; return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  msg.textContent = "El pago sigue pendiente. Si pagaste, se va a confirmar en unos minutos.";
})();
