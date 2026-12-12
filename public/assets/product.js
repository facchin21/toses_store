"use strict";
(async () => {
  const user = await renderHeader();
  const app = document.getElementById("app");
  const id = qs("id");
  if (!isUuid(id)) { app.replaceChildren(el("h1", { text: "Producto no encontrado" })); return; }

  let p;
  try { p = await Store.get("/products/" + id); }
  catch { app.replaceChildren(el("h1", { text: "Producto no encontrado" })); return; }
  document.title = p.name + " · Toses Store";

  const qty = el("input", { type: "number", min: 1, max: Math.min(99, Math.max(1, p.stock)), value: 1, step: 1, "aria-label": "Cantidad" });
  const addBtn = el("button", { class: "btn", type: "button", text: "Agregar al carrito", disabled: p.stock === 0 });
  addBtn.addEventListener("click", async () => {
    if (!requireLogin(user)) return;
    try {
      await Store.post("/me/cart/items", { productId: p.id, quantity: Number(qty.value) });
      flash(app, "Agregado al carrito", "ok");
    } catch (e) { flash(app, e.message); }
  });

  const detail = el("section", { class: "product" },
    el("img", { src: imgUrl(p.imageId), alt: p.name }),
    el("div", {},
      el("span", { class: "tag", text: p.category }),
      el("h1", { text: p.name }),
      el("p", { class: "price big", text: money(p.priceCents) }),
      el("p", { text: p.description }),
      el("p", { class: "muted", text: p.stock > 0 ? "Stock: " + p.stock : "Sin stock" }),
      el("div", { class: "row" }, qty, addBtn),
    ),
  );

  const reviewsBox = el("section", { class: "reviews" }, el("h2", { text: "Reseñas" }));
  app.replaceChildren(detail, reviewsBox);

  let mine = [];
  if (user) { try { mine = (await Store.get("/me/reviews")).items; } catch {} }
  const myReview = mine.find((r) => r.productId === p.id);

  const list = el("div", {});
  async function loadReviews() {
    const { items } = await Store.get("/products/" + p.id + "/reviews");
    list.replaceChildren(...(items.length ? items.map((r) =>
      el("article", { class: "review" },
        el("div", { class: "stars", "aria-label": r.rating + " de 5", text: "★".repeat(r.rating) + "☆".repeat(5 - r.rating) }),
        el("p", { text: r.text }), // texto plano: <img onerror> se ve literal
        el("small", { class: "muted", text: r.author + " · " + new Date(r.createdAt).toLocaleDateString("es-AR") }),
        user && user.role === "admin" ? el("button", { class: "link danger", type: "button", text: "Moderar (borrar)", onclick: async () => {
          if (!confirm("¿Borrar esta reseña?")) return;
          try { await Store.del("/admin/api/reviews/" + r.id); loadReviews(); } catch (e) { flash(app, e.message); }
        } }) : null,
      )) : [el("p", { class: "muted", text: "Todavía no hay reseñas." })]));
  }

  if (user) {
    const rating = el("select", { name: "rating", "aria-label": "Puntaje" },
      ...[5, 4, 3, 2, 1].map((n) => el("option", { value: n, text: n + " ★", selected: myReview && myReview.rating === n })));
    const text = el("textarea", { name: "text", maxlength: 1000, required: true, placeholder: "Contá tu experiencia" });
    text.value = myReview ? myReview.text : "";
    const form = el("form", { class: "stack" }, el("h3", { text: myReview ? "Editar tu reseña" : "Dejá tu reseña" }), rating, text,
      el("div", { class: "row" },
        el("button", { class: "btn", type: "submit", text: myReview ? "Guardar" : "Publicar" }),
        myReview ? el("button", { class: "btn ghost", type: "button", text: "Borrar", onclick: async () => {
          try { await Store.del("/me/reviews/" + myReview.id); location.reload(); } catch (e) { flash(app, e.message); }
        } }) : null));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = { rating: Number(rating.value), text: text.value };
      try {
        if (myReview) await Store.patch("/me/reviews/" + myReview.id, body);
        else await Store.post("/products/" + p.id + "/reviews", body);
        location.reload();
      } catch (err) { flash(app, err.message); }
    });
    reviewsBox.append(form);
  } else {
    reviewsBox.append(el("p", {}, el("a", { href: "/login.html?next=" + encodeURIComponent("/product.html?id=" + p.id), text: "Ingresá" }), " para dejar una reseña."));
  }
  reviewsBox.append(list);
  loadReviews();
})();
