"use strict";
(async () => {
  const user = await renderHeader();
  if (!requireLogin(user)) return;
  const app = document.getElementById("app");
  const { items } = await Store.get("/me/orders");
  app.replaceChildren(
    el("div", { class: "page" },
    el("p", { class: "etiqueta", text: "Cuenta" }),
    el("h1", { text: "Mis pedidos" }),
    items.length === 0 ? el("div", { class: "empty" },
      el("h2", { text: "Todavía no hiciste pedidos." }),
      el("p", { class: "muted", text: "Cuando confirmes una compra, el estado aparece acá." }),
      el("a", { class: "btn", href: "/", text: "Ver el catálogo" })) :
      el("table", { class: "table" },
        el("thead", {}, el("tr", {}, ...["Pedido", "Fecha", "Estado", "Total"].map((h) => el("th", { text: h })))),
        el("tbody", {}, items.map((o) => el("tr", {},
          el("td", {}, el("a", { href: "/order.html?id=" + o.id, text: "#" + o.id.slice(0, 8) })),
          el("td", { text: new Date(o.createdAt).toLocaleString("es-AR") }),
          el("td", {}, el("span", { class: "status " + o.status, text: STATUS[o.status] || o.status })),
          el("td", { text: money(o.totalCents) }),
        )))),
    ),
  );
  reveal(document);
})();
