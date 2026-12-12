"use strict";
(async () => {
  const user = await renderHeader();
  if (!requireLogin(user)) return;
  const app = document.getElementById("app");
  const a = user.address || {};
  const field = (name, label, attrs = {}) => el("label", {}, label, el("input", { name, value: a[name] || "", ...attrs }));

  const addrForm = el("form", { class: "card-form stack" },
    el("h2", { text: "Dirección de envío" }),
    field("street", "Calle", { required: true, maxlength: 120 }),
    el("div", { class: "row" }, field("number", "Número", { required: true, maxlength: 20 }), field("unit", "Piso / Depto", { maxlength: 20 })),
    el("div", { class: "row" }, field("city", "Ciudad", { required: true, maxlength: 80 }), field("province", "Provincia", { required: true, maxlength: 80 })),
    el("div", { class: "row" }, field("postalCode", "Código postal", { required: true, maxlength: 12 }), field("country", "País", { required: true, maxlength: 60 })),
    field("phone", "Teléfono", { required: true, maxlength: 25, inputmode: "tel" }),
    el("button", { class: "btn", type: "submit", text: "Guardar dirección" }),
  );
  addrForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(addrForm));
    if (!body.unit) delete body.unit;
    try { await Store.put("/me/address", body); flash(addrForm, "Dirección guardada", "ok"); }
    catch (err) { flash(addrForm, err.message === "Solicitud inválida" ? "Revisá los datos de la dirección" : err.message); }
  });

  const cur = el("input", { type: "password", name: "currentPassword", required: true, autocomplete: "current-password", maxlength: 128 });
  const nw = el("input", { type: "password", name: "newPassword", required: true, minlength: 12, maxlength: 128, autocomplete: "new-password" });
  const pwForm = el("form", { class: "card-form stack" },
    el("h2", { text: "Cambiar contraseña" }),
    el("label", {}, "Contraseña actual", cur),
    el("label", {}, "Nueva contraseña (12 a 128)", nw),
    el("button", { class: "btn ghost", type: "submit", text: "Cambiar" }),
    el("p", { class: "muted small", text: "Se cierran todas tus otras sesiones." }));
  pwForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await Store.post("/api/auth/change-password", { currentPassword: cur.value, newPassword: nw.value });
      Store.resetSession(); pwForm.reset(); flash(pwForm, "Contraseña actualizada", "ok");
    } catch (err) { flash(pwForm, err.status === 400 ? (err.message || "Datos inválidos") : "No se pudo cambiar la contraseña"); }
  });

  app.replaceChildren(
    el("div", { class: "page" },
      el("p", { class: "etiqueta", text: "Cuenta" }),
      el("h1", { text: "Mi perfil" }),
      el("p", {}, el("strong", { text: user.name }), " · ", user.email),
      el("div", { class: "two-col" }, addrForm, pwForm),
    ),
  );
  reveal(document);
})();
