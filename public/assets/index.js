"use strict";
(async () => {
  await renderHeader();
  const app = document.getElementById("app");
  const params = new URLSearchParams(location.search);
  const search = (params.get("search") || "").slice(0, 80);
  const isHome = !search && !params.get("category") && !params.get("minPrice") && !params.get("maxPrice") && !params.get("sort") && !params.get("page");

  const form = el("form", { class: "filters", role: "search", action: "/", method: "get" },
    el("input", { name: "search", type: "search", placeholder: "Buscar productos…", value: search, maxlength: 80, "aria-label": "Buscar productos" }),
    el("select", { name: "category", "aria-label": "Categoría" },
      el("option", { value: "", text: "Todas las categorías" }),
      ...["ropa", "calzado", "accesorios", "hogar", "tecnologia"].map((c) =>
        el("option", { value: c, text: CAT_LABEL[c] || c, selected: params.get("category") === c })),
    ),
    el("input", { name: "minPrice", type: "number", min: 0, step: 1, placeholder: "Precio mín. ($)", value: params.get("minPrice") ? Number(params.get("minPrice")) / 100 : null, "data-cents": "1", "aria-label": "Precio mínimo" }),
    el("input", { name: "maxPrice", type: "number", min: 0, step: 1, placeholder: "Precio máx. ($)", value: params.get("maxPrice") ? Number(params.get("maxPrice")) / 100 : null, "data-cents": "1", "aria-label": "Precio máximo" }),
    el("select", { name: "sort", "aria-label": "Orden" },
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

  const heading = el(isHome ? "h2" : "h1", { text: search ? "Resultados para “" + search + "”" : "Catálogo" }); // textContent: XSS reflejado imposible
  const grid = el("div", { class: "grid", "aria-busy": "true" });
  const pager = el("nav", { class: "pager", "aria-label": "Páginas" });
  const status = el("p", { class: "sr", role: "status", text: "Cargando productos" });
  const catalog = el("section", { class: "catalogo", id: "catalogo" },
    el("div", { class: "catalogo-head" },
      el("p", { class: "etiqueta", text: search ? "Búsqueda" : "Catálogo" }),
      heading,
      isHome ? el("p", { class: "muted", text: "Lo que hay ahora en la tienda, con foto, precio y stock." }) : null,
    ),
    form,
    status,
    grid,
    pager,
  );

  const pieces = [];
  if (isHome) pieces.push(homeHero(), careLines(), pharmacyNotice());
  pieces.push(catalog);
  app.replaceChildren(...pieces);
  grid.replaceChildren(...Array.from({ length: 8 }, skeletonCard));
  reveal(document);

  const api = new URLSearchParams();
  for (const k of ["search", "category", "minPrice", "maxPrice", "sort", "page"]) if (params.get(k)) api.set(k, params.get(k));
  try {
    const data = await Store.get("/products?" + api.toString());
    grid.setAttribute("aria-busy", "false");
    if (data.items.length === 0) {
      status.textContent = "No encontramos productos.";
      grid.replaceChildren(el("div", { class: "empty" },
        el("p", { class: "etiqueta", text: "Sin resultados" }),
        el("h2", { text: "No encontramos productos." }),
        el("p", { class: "muted", text: "Probá con otra palabra o mirá todo el catálogo." }),
        el("a", { class: "btn", href: "/", text: "Ver todo" }),
      ));
    } else {
      status.textContent = data.total + (data.total === 1 ? " producto" : " productos");
      grid.replaceChildren(...data.items.map(productCard));
    }
    const pages = Math.ceil(data.total / data.pageSize);
    for (let i = 1; i <= pages && pages > 1; i++) {
      const q = new URLSearchParams(api); q.set("page", String(i));
      pager.append(el("a", {
        href: "/?" + q.toString(),
        class: i === data.page ? "active" : "",
        "aria-current": i === data.page ? "page" : null,
        text: String(i),
      }));
    }
  } catch (e) {
    grid.setAttribute("aria-busy", "false");
    grid.replaceChildren();
    status.textContent = "";
    flash(app, e.status === 429 ? "Demasiadas búsquedas, esperá un momento." : "Búsqueda inválida.");
  }
})();

function homeHero() {
  return el("section", { class: "hero", id: "inicio" },
    el("div", { class: "hero-inner" },
      el("p", { class: "etiqueta", text: "Farmacia de venta libre" }),
      el("h1", {},
        el("span", { class: "pal" }, el("span", { text: "Alivio para la tos." })),
        el("span", { class: "pal" }, el("span", {}, "Cuidado para la ", el("em", { text: "boca." }))),
      ),
      el("p", { class: "hero-lead", text: "Barbijos, jarabes, enjuagues, pastas, cepillos, hilo dental, pastillas y sprays. Lo cotidiano, con la claridad de una farmacia." }),
      el("div", { class: "acciones" },
        el("a", { class: "btn", href: "/#catalogo", text: "Ver el catálogo" }),
        el("a", { class: "btn ghost", href: "/register.html", text: "Crear cuenta" }),
      ),
    ),
    wordTape(),
  );
}

function wordTape() {
  const words = ["Barbijos", "Jarabes", "Enjuagues", "Pastas", "Cepillos", "Hilo dental", "Pastillas", "Sprays"];
  const row = (hidden) => el("ul", hidden ? { class: "cinta-copia", "aria-hidden": "true" } : {},
    ...words.map((w) => el("li", { text: w })));
  return el("div", { class: "cinta", "aria-label": "Líneas de la tienda" },
    el("div", { class: "cinta-fila" }, row(false), row(true)));
}

function careLines() {
  const lines = [
    ["icon-barbijo.svg", "Barbijos", "Una barrera simple para el día a día, cuando hay tos cerca."],
    ["icon-jarabe.svg", "Jarabes", "Alivio de venta libre, con el prospecto siempre a mano."],
    ["icon-bucal.svg", "Cuidado bucal", "Enjuagues, pastas, cepillos, hilo, pastillas y sprays."],
  ];
  const chips = [
    ["icon-barbijo.svg", "Barbijos"],
    ["icon-jarabe.svg", "Jarabes"],
    ["icon-bucal.svg", "Bucal"],
    ["icon-pastilla.svg", "Pastillas"],
    ["icon-spray.svg", "Sprays"],
  ];
  return el("section", { class: "lineas aparece" },
    el("div", { class: "lineas-head" },
      el("div", {},
        el("p", { class: "etiqueta", text: "Líneas" }),
        el("h2", { text: "Tres cuidados. Un mostrador." }),
      ),
      el("p", { text: "Elegí por lo que necesitás hoy. Cada pieza del catálogo lleva su categoría, su precio y si hay stock." }),
    ),
    el("ul", { class: "chips" }, ...chips.map(([src, label]) =>
      el("li", { class: "chip" }, el("img", { src: "/assets/" + src, alt: "" }), label))),
    el("ul", { class: "lineas-grid" }, ...lines.map(([src, title, copy]) =>
      el("li", { class: "linea-card" },
        el("img", { src: "/assets/" + src, alt: "" }),
        el("h3", { text: title }),
        el("p", { text: copy }),
      ))),
  );
}

function pharmacyNotice() {
  return el("p", { class: "aviso", text: "La venta de medicamentos de venta libre está sujeta a farmacia habilitada. Este sitio no reemplaza la consulta con el farmacéutico." });
}

function skeletonCard() {
  return el("div", { class: "card skeleton", "aria-hidden": "true" },
    el("div", { class: "card-media sk sk-img" }),
    el("div", { class: "card-body" },
      el("div", { class: "sk sk-line short" }),
      el("div", { class: "sk sk-line mid" }),
      el("div", { class: "sk sk-line short" }),
    ),
  );
}

function productCard(p) {
  return el("a", { class: "card", href: "/product.html?id=" + p.id },
    el("div", { class: "card-media" },
      el("img", { src: imgUrl(p.imageId), alt: p.name }),
      p.stock === 0 ? el("span", { class: "badge-stock", text: "Sin stock" }) : null,
    ),
    el("div", { class: "card-body" },
      catTag(p.category),
      el("h3", { text: p.name }),
      el("strong", { class: "price", text: money(p.priceCents) }),
    ),
  );
}
