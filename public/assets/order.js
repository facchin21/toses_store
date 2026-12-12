"use strict";
(async () => {
  const user = await renderHeader();
  if (!requireLogin(user)) return;
  const app = document.getElementById("app");
  const id = qs("id");
  let o;
  try { if (!isUuid(id)) throw new Error(); o = await Store.get("/me/orders/" + id); }
  catch { app.replaceChildren(el("div", { class: "page empty" }, el("h1", { text: "Pedido no encontrado" }), el("a", { class: "btn", href: "/orders.html", text: "Volver a pedidos" }))); reveal(document); return; }
  const a = o.shippingAddress || {};
  app.replaceChildren(
    el("div", { class: "page" },
    el("p", { class: "etiqueta", text: "Pedido" }),
    el("h1", { text: "Pedido #" + o.id.slice(0, 8) }),
    el("p", {}, el("span", { class: "status " + o.status, text: STATUS[o.status] || o.status }), " · ", new Date(o.createdAt).toLocaleString("es-AR")),
    el("table", { class: "table" },
      el("thead", {}, el("tr", {}, ...["Producto", "Precio", "Cant.", "Subtotal"].map((h) => el("th", { text: h })))),
      el("tbody", {}, o.items.map((i) => el("tr", {},
        el("td", { text: i.name }), el("td", { text: money(i.unitPriceCents) }),
        el("td", { text: i.quantity }), el("td", { text: money(i.unitPriceCents * i.quantity) }))))),
    el("dl", { class: "summary" },
      el("dt", { text: "Subtotal" }), el("dd", { text: money(o.subtotalCents) }),
      el("dt", { text: "Descuento" + (o.couponCode ? " (" + o.couponCode + ")" : "") }), el("dd", { text: "− " + money(o.discountCents) }),
      el("dt", { class: "total", text: "Total" }), el("dd", { class: "total", text: money(o.totalCents) })),
    el("h2", { text: "Dirección de envío" }),
    el("address", {},
      el("div", { text: [a.street, a.number, a.unit].filter(Boolean).join(" ") }),
      el("div", { text: [a.city, a.province, a.postalCode].filter(Boolean).join(", ") }),
      el("div", { text: a.country }), el("div", { text: "Tel: " + (a.phone || "") })),
    ),
  );
  reveal(document);
})();
