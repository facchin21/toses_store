"use strict";
(async () => {
  const user = await renderHeader();
  if (!requireLogin(user)) return;
  const app = document.getElementById("app");
  const { items } = await Store.get("/me/orders");
  app.replaceChildren(
    el("h1", { text: "Mis pedidos" }),
    items.length === 0 ? el("p", { class: "muted", text: "Todavía no hiciste pedidos." }) :
      el("table", { class: "table" },
        el("thead", {}, el("tr", {}, ...["Pedido", "Fecha", "Estado", "Total"].map((h) => el("th", { text: h })))),
        el("tbody", {}, items.map((o) => el("tr", {},
          el("td", {}, el("a", { href: "/order.html?id=" + o.id, text: "#" + o.id.slice(0, 8) })),
          el("td", { text: new Date(o.createdAt).toLocaleString("es-AR") }),
          el("td", {}, el("span", { class: "status " + o.status, text: STATUS[o.status] || o.status })),
          el("td", { text: money(o.totalCents) }),
        )))),
  );
})();
