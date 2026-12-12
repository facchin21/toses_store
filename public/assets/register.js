"use strict";
(async () => {
  await renderHeader();
  const app = document.getElementById("app");
  const name = el("input", { name: "name", required: true, maxlength: 60, autocomplete: "nickname" });
  const email = el("input", { type: "email", name: "email", required: true, autocomplete: "username", maxlength: 254 });
  const password = el("input", { type: "password", name: "password", required: true, minlength: 12, maxlength: 128, autocomplete: "new-password" });
  const form = el("form", { class: "card-form stack" },
    el("h1", { text: "Crear cuenta" }),
    el("label", {}, "Nombre visible (se muestra en tus reseñas)", name),
    el("label", {}, "Email", email),
    el("label", {}, "Contraseña (12 a 128 caracteres)", password),
    el("button", { class: "btn", type: "submit", text: "Crear cuenta" }),
  );
  app.replaceChildren(form);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await Store.post("/api/auth/sign-up/email", { name: name.value, email: email.value, password: password.value });
      await Store.post("/api/auth/sign-in/email", { email: email.value, password: password.value });
      Store.resetSession();
      location.assign("/profile.html");
    } catch (err) {
      flash(form, err.status === 429 ? "Demasiados intentos. Probá más tarde." :
        err.status === 400 ? (err.message || "Revisá los datos") : "No pudimos crear la cuenta con esos datos");
    }
  });
})();
