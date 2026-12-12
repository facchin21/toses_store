"use strict";
(async () => {
  await renderHeader();
  const app = document.getElementById("app");
  const email = el("input", { type: "email", name: "email", required: true, autocomplete: "username", maxlength: 254 });
  const password = el("input", { type: "password", name: "password", required: true, autocomplete: "current-password", maxlength: 128 });
  const form = el("form", { class: "card-form stack" },
    el("p", { class: "etiqueta", text: "Cuenta" }),
    el("h1", { text: "Ingresar" }),
    el("label", {}, "Email", email),
    el("label", {}, "Contraseña", password),
    el("button", { class: "btn", type: "submit", text: "Ingresar" }),
    el("p", { class: "muted" }, "¿No tenés cuenta? ", el("a", { href: "/register.html", text: "Creá una" })),
  );
  app.replaceChildren(el("div", { class: "auth" },
    el("div", { class: "auth-copy aparece" },
      el("p", { class: "frase" }, "Tu cuidado, ", el("em", { text: "en un solo lugar." })),
      el("p", { class: "muted", text: "El carrito, la dirección y las reseñas quedan en tu cuenta." }),
    ),
    form,
  ));
  reveal(document);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await Store.post("/api/auth/sign-in/email", { email: email.value, password: password.value });
      Store.resetSession();
      const next = qs("next");
      // Solo redirecciones internas (anti open redirect).
      location.assign(next && next.startsWith("/") && !next.startsWith("//") ? next : "/");
    } catch (err) {
      // Mensaje genérico: no revela si falló el email o la contraseña.
      flash(form, err.status === 429 ? "Demasiados intentos. Probá en unos minutos." : "Email o contraseña incorrectos");
    }
  });
})();
