"use strict";
(async () => {
  await renderHeader();
  const app = document.getElementById("app");
  const params = new URLSearchParams(location.search);
  const search = (params.get("search") || "").slice(0, 80);

  const form = el("form", { class: "filters", role: "search", action: "/", method: "get" },
    el("input", { name: "search", type: "search", placeholder: "Buscar productos…", value: search, maxlength: 80 }),
    el("select", { name: "category" },
      el("option", { value: "", text: "Todas las categorías" }),
      ...["ropa", "calzado", "accesorios", "hogar", "tecnologia", "barbijos", "jarabes", "productos bucales"].map((c) =>
        el("option", { value: c, text: c[0].toUpperCase() + c.slice(1), selected: params.get("category") === c })),
    ),
    el("input", { name: "minPrice", type: "number", min: 0, step: 1, placeholder: "Precio mín. ($)", value: params.get("minPrice") ? Number(params.get("minPrice")) / 100 : null, "data-cents": "1" }),
    el("input", { name: "maxPrice", type: "number", min: 0, step: 1, placeholder: "Precio máx. ($)", value: params.get("maxPrice") ? Number(params.get("maxPrice")) / 100 : null, "data-cents": "1" }),
    el("select", { name: "sort" },
      ...[["newest", "Más nuevos"], ["price_asc", "Menor precio"], ["price_desc", "Mayor precio"], ["name_asc", "Nombre"]].map(([v, t]) =>
        el("option", { value: v, text: t, selected: params.get("sort") === v })),
    ),
    el("button", { class: "btn", type: "submit", text: "Buscar" }),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const out = new URLSearchParams();
    for (const [k, v] of new FormData(form)) {
      if (v === "") continue;
      out.set(k, form.elements[k].dataset.cents ? String(Math.round(Number(v) * 100)) : v);
    }
    location.assign("/?" + out.toString());
  });

  const heading = el("h1", { text: search ? "Resultados para “" + search + "”" : "Catálogo" }); // textContent: XSS reflejado imposible
  const grid = el("div", { class: "grid" });
  const pager = el("div", { class: "pager" });
  app.replaceChildren(heading, form, grid, pager);

  const api = new URLSearchParams();
  for (const k of ["search", "category", "minPrice", "maxPrice", "sort", "page"]) if (params.get(k)) api.set(k, params.get(k));
  try {
    const data = await Store.get("/products?" + api.toString());
    if (data.items.length === 0) grid.append(el("p", { class: "muted", text: "No encontramos productos." }));
    for (const p of data.items) {
      grid.append(el("a", { class: "card", href: "/product.html?id=" + p.id },
        el("img", { src: imgUrl(p.imageId), alt: p.name }),
        el("div", { class: "card-body" },
          el("span", { class: "tag", text: p.category }),
          el("h3", { text: p.name }),
          el("strong", { class: "price", text: money(p.priceCents) }),
          p.stock === 0 ? el("span", { class: "muted", text: "Sin stock" }) : null,
        ),
      ));
    }
    const pages = Math.ceil(data.total / data.pageSize);
    for (let i = 1; i <= pages && pages > 1; i++) {
      const q = new URLSearchParams(api); q.set("page", String(i));
      pager.append(el("a", { href: "/?" + q.toString(), class: i === data.page ? "active" : "", text: String(i) }));
    }
  } catch (e) {
    flash(app, e.status === 429 ? "Demasiadas búsquedas, esperá un momento." : "Búsqueda inválida.");
  }
})();
