// El panel se sirve desde Express (detrás de requireRole('admin')), no desde /public,
// para que /admin no sea accesible sin sesión de admin. El JS va como string para
// que quede incluido en el bundle de la función de Vercel.

export const ADMIN_HTML = String.raw`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Admin · Toses Store</title>
<meta name="theme-color" content="#0a0a0a">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/styles.css">
</head>
<body>
<a class="skip" href="#app">Saltar al contenido</a>
<header id="site-header"></header>
<main id="app" class="container admin-grid"></main>
<script src="/assets/api.js" defer></script>
<script src="/admin/app.js" defer></script>
</body>
</html>`;

export const ADMIN_JS = String.raw`"use strict";
(async () => {
  await renderHeader();
  const app = document.getElementById("app");
  const CATS = ["ropa", "calzado", "accesorios", "hogar", "tecnologia"];
  const toCents = (v) => Math.round(Number(v) * 100);

  // ---- Alta de producto
  const f = {
    name: el("input", { required: true, maxlength: 120, placeholder: "Nombre" }),
    description: el("input", { maxlength: 2000, placeholder: "Descripción" }),
    category: el("select", {}, ...CATS.map((c) => el("option", { value: c, text: c }))),
    price: el("input", { type: "number", min: "0.01", step: "0.01", required: true, placeholder: "Precio $" }),
    stock: el("input", { type: "number", min: 0, step: 1, required: true, placeholder: "Stock" }),
  };
  const createForm = el("form", { class: "stack" }, el("h2", { text: "Nuevo producto" }),
    el("div", { class: "row" }, f.name, f.category, f.price, f.stock), f.description,
    el("button", { class: "btn", type: "submit", text: "Crear" }));
  createForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await Store.post("/admin/api/products", { name: f.name.value, description: f.description.value, category: f.category.value, priceCents: toCents(f.price.value), stock: Number(f.stock.value) });
      createForm.reset(); loadProducts(); flash(app, "Producto creado", "ok");
    } catch (err) { flash(app, err.message); }
  });

  const productsBody = el("tbody");
  const ordersBody = el("tbody");
  app.replaceChildren(
    el("h1", { text: "Panel de administración" }),
    createForm,
    el("section", {}, el("h2", { text: "Productos" }),
      el("table", { class: "table" },
        el("thead", {}, el("tr", {}, ...["Imagen", "Nombre", "Precio $", "Stock", "Activo", ""].map((h) => el("th", { text: h })))),
        productsBody)),
    el("section", {}, el("h2", { text: "Todos los pedidos" }),
      el("table", { class: "table" },
        el("thead", {}, el("tr", {}, ...["Pedido", "Cliente", "Fecha", "Estado", "Ítems", "Total", "Envío", ""].map((h) => el("th", { text: h })))),
        ordersBody)),
  );

  async function loadProducts() {
    const { items } = await Store.get("/admin/api/products");
    productsBody.replaceChildren(...items.map((p) => {
      const name = el("input", { value: p.name, maxlength: 120 });
      const price = el("input", { type: "number", min: "0.01", step: "0.01", value: (p.priceCents / 100).toFixed(2) });
      const stock = el("input", { type: "number", min: 0, step: 1, value: p.stock });
      const active = el("input", { type: "checkbox" }); active.checked = p.active;
      const file = el("input", { type: "file" });
      file.setAttribute("accept", "image/jpeg,image/png,image/webp");
      file.addEventListener("change", async () => {
        const fl = file.files[0]; if (!fl) return;
        if (fl.size > 2 * 1024 * 1024) { flash(app, "Máximo 2 MB"); return; }
        try { await Store.upload("/admin/api/products/" + p.id + "/image", fl); loadProducts(); } catch (err) { flash(app, err.message); }
      });
      return el("tr", {},
        el("td", {}, el("img", { src: imgUrl(p.imageId), alt: "", class: "thumb" }), file),
        el("td", {}, name), el("td", {}, price), el("td", {}, stock), el("td", {}, active),
        el("td", {}, el("button", { class: "btn small", type: "button", text: "Guardar", onclick: async () => {
          try {
            await Store.patch("/admin/api/products/" + p.id, { name: name.value, priceCents: toCents(price.value), stock: Number(stock.value), active: active.checked });
            flash(app, "Guardado", "ok"); loadProducts();
          } catch (err) { flash(app, err.message); }
        } }), " ",
        p.active ? el("button", { class: "link danger", type: "button", text: "Dar de baja", onclick: async () => {
          if (!confirm("¿Dar de baja este producto?")) return;
          try { await Store.del("/admin/api/products/" + p.id); loadProducts(); } catch (err) { flash(app, err.message); }
        } }) : null));
    }));
  }

  async function loadOrders() {
    const { items } = await Store.get("/admin/api/orders");
    ordersBody.replaceChildren(...items.map((o) => {
      const a = o.shippingAddress || {};
      return el("tr", {},
        el("td", { text: "#" + o.id.slice(0, 8) }),
        el("td", {}, el("div", { text: o.customerName }), el("small", { class: "muted", text: o.customerEmail })),
        el("td", { text: new Date(o.createdAt).toLocaleString("es-AR") }),
        el("td", {}, el("span", { class: "status " + o.status, text: STATUS[o.status] || o.status })),
        el("td", { text: o.items }),
        el("td", { text: money(o.totalCents) }),
        el("td", { class: "small", text: [a.street, a.number, a.city].filter(Boolean).join(" ") }),
        el("td", {}, o.status === "paid" ? el("button", { class: "btn small", type: "button", text: "Marcar enviado", onclick: async () => {
          try { await Store.patch("/admin/api/orders/" + o.id + "/status", { status: "shipped" }); loadOrders(); } catch (err) { flash(app, err.message); }
        } }) : null));
    }));
  }

  loadProducts().catch((e) => flash(app, e.message));
  loadOrders().catch((e) => flash(app, e.message));
})();
`;
