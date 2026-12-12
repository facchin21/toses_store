"use strict";
(async () => {
  const user = await renderHeader();
  if (!requireLogin(user)) return;
  const app = document.getElementById("app");

  function render(cart) {
    const rows = cart.lines.map((l) => {
      const qty = el("input", { type: "number", min: 1, max: 99, step: 1, value: l.quantity, "aria-label": "Cantidad de " + l.name });
      qty.addEventListener("change", () => act(() => Store.patch("/me/cart/items/" + l.productId, { quantity: Number(qty.value) })));
      return el("tr", {},
        el("td", {}, el("a", { href: "/product.html?id=" + l.productId, text: l.name }), l.available ? null : el("small", { class: "danger", text: " (sin stock suficiente)" })),
        el("td", { text: money(l.unitPriceCents) }),
        el("td", {}, qty),
        el("td", { text: money(l.lineTotalCents) }),
        el("td", {}, el("button", { class: "link danger", type: "button", text: "Quitar", onclick: () => act(() => Store.del("/me/cart/items/" + l.productId)) })),
      );
    });

    const code = el("input", { name: "code", maxlength: 32, placeholder: "Código de cupón", pattern: "[A-Za-z0-9_-]+" });
    const couponForm = el("form", { class: "row" }, code, el("button", { class: "btn ghost", type: "submit", text: "Aplicar" }));
    couponForm.addEventListener("submit", (e) => { e.preventDefault(); act(() => Store.post("/me/cart/coupon", { code: code.value })); });

    const checkout = el("button", { class: "btn", type: "button", text: "Pagar con Mercado Pago", disabled: cart.lines.length === 0 });
    checkout.addEventListener("click", async () => {
      checkout.disabled = true;
      try {
        const { checkoutUrl } = await Store.post("/me/checkout", {});
        const u = new URL(checkoutUrl);
        if (u.protocol !== "https:" || !/(^|\.)mercadopago\.com(\.ar)?$/.test(u.hostname)) throw new Error("URL de pago inválida");
        location.assign(u.href); // el monto ya lo fijó el backend en Mercado Pago
      } catch (e) { flash(app, e.message); checkout.disabled = false; }
    });

    app.replaceChildren(
      el("div", { class: "page" },
        el("p", { class: "etiqueta", text: "Compra" }),
        el("h1", { text: "Tu carrito" }),
        cart.lines.length === 0
          ? el("div", { class: "empty" },
            el("h2", { text: "Todavía no hay nada." }),
            el("p", { class: "muted", text: "Cuando agregues un producto, el total aparece acá." }),
            el("a", { class: "btn", href: "/", text: "Ver el catálogo" }))
          : el("table", { class: "table" },
            el("thead", {}, el("tr", {}, ...["Producto", "Precio", "Cantidad", "Subtotal", ""].map((h) => el("th", { text: h })))),
            el("tbody", {}, rows)),
        el("div", { class: "summary" },
          cart.coupon
            ? el("p", {}, "Cupón ", el("strong", { text: cart.coupon.code }), " ", el("button", { class: "link", type: "button", text: "quitar", onclick: () => act(() => Store.del("/me/cart/coupon")) }))
            : couponForm,
          el("dl", {},
            el("dt", { text: "Subtotal" }), el("dd", { text: money(cart.subtotalCents) }),
            el("dt", { text: "Descuento" }), el("dd", { text: "− " + money(cart.discountCents) }),
            el("dt", { class: "total", text: "Total" }), el("dd", { class: "total", text: money(cart.totalCents) })),
          checkout,
          el("p", { class: "muted small", text: "Necesitás una dirección de envío cargada en tu perfil." }),
        ),
      ),
    );
    reveal(document);
  }

  async function act(fn) {
    try { render(await fn()); } catch (e) { flash(app, e.message); render(await Store.get("/me/cart")); }
  }
  render(await Store.get("/me/cart"));
})();
