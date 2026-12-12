// Helper común. Reglas: nada de innerHTML/eval; todo el texto va por textContent.
// La sesión vive en una cookie HttpOnly: este JS nunca la ve ni la guarda.
"use strict";

const Store = (() => {
  let csrf = null;
  let me; // undefined = no consultado, null = sin sesión

  async function request(method, url, body, opts = {}) {
    const headers = { Accept: "application/json" };
    const init = { method, headers, credentials: "same-origin", redirect: "error" };
    if (body !== undefined) {
      if (opts.raw) {
        init.body = body;
        headers["Content-Type"] = "application/octet-stream";
      } else {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
    }
    const needsCsrf = method !== "GET" && !url.startsWith("/api/auth/");
    if (needsCsrf) headers["X-CSRF-Token"] = await getCsrf();
    let res = await fetch(url, init);
    if (res.status === 403 && needsCsrf) {
      csrf = null; // token viejo (p. ej. tras re-login): se pide otro y se reintenta una vez
      headers["X-CSRF-Token"] = await getCsrf();
      res = await fetch(url, init);
    }
    let data = null;
    try { data = await res.json(); } catch { /* sin body */ }
    if (!res.ok) {
      const err = new Error((data && typeof data.error === "string" && data.error) || (data && data.message) || "Error");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function getCsrf() {
    if (!csrf) {
      const r = await fetch("/api/csrf", { credentials: "same-origin" });
      if (!r.ok) throw Object.assign(new Error("No autenticado"), { status: r.status });
      csrf = (await r.json()).token;
    }
    return csrf;
  }

  async function currentUser() {
    if (me !== undefined) return me;
    try { me = await request("GET", "/me/profile"); } catch { me = null; }
    return me;
  }

  return {
    get: (u) => request("GET", u),
    post: (u, b) => request("POST", u, b ?? {}),
    put: (u, b) => request("PUT", u, b),
    patch: (u, b) => request("PATCH", u, b),
    del: (u) => request("DELETE", u),
    upload: (u, file) => request("PUT", u, file, { raw: true }),
    currentUser,
    resetSession() { me = undefined; csrf = null; },
  };
})();

/** Crea elementos de forma segura. Atributos por allowlist; texto siempre como textContent. */
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else if (k === "href") node.setAttribute("href", safeHref(v));
    else if (k === "src") node.setAttribute("src", safeSrc(v));
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (/^(id|type|name|value|placeholder|min|max|step|for|alt|required|disabled|maxlength|minlength|autocomplete|selected|role|aria-[a-z]+|data-[a-z-]+|title|pattern|inputmode)$/.test(k)) {
      node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// Solo rutas relativas propias o https (nunca esquemas peligrosos como data:).
function safeHref(v) {
  const s = String(v);
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  try { const u = new URL(s); if (u.protocol === "https:") return u.href; } catch {}
  return "#";
}
function safeSrc(v) {
  const s = String(v);
  return /^\/(images\/[0-9a-f-]{36}|assets\/[a-z0-9._-]+)$/.test(s) ? s : "/assets/placeholder.svg";
}

const money = (cents) =>
  new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(cents / 100);
const imgUrl = (id) => (id ? "/images/" + id : "/assets/placeholder.svg");
const qs = (name) => new URLSearchParams(location.search).get(name);
const isUuid = (s) => typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const STATUS = { pending_payment: "Pendiente de pago", paid: "Pagado", shipped: "Enviado", cancelled: "Cancelado", expired: "Vencido" };

// Etiquetas visibles. Los values que viajan a la API no cambian.
const CAT_LABEL = { ropa: "Ropa", calzado: "Calzado", accesorios: "Accesorios", hogar: "Hogar", tecnologia: "Tecnología" };

function catTag(category) {
  const known = Object.prototype.hasOwnProperty.call(CAT_LABEL, category);
  return el("span", { class: "tag" + (known ? " tag-" + category : "") },
    known ? el("img", { src: "/assets/icon-" + category + ".svg", alt: "" }) : null,
    CAT_LABEL[category] || category,
  );
}

function reveal(root) {
  const scope = root || document;
  const nodes = scope.querySelectorAll ? scope.querySelectorAll(".aparece:not(.visible)") : [];
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || typeof IntersectionObserver !== "function") {
    nodes.forEach((n) => n.classList.add("visible"));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("visible");
      io.unobserve(entry.target);
    }
  }, { threshold: 0.08, rootMargin: "0px 0px 12% 0px" });
  nodes.forEach((n) => io.observe(n));
}

function flash(container, message, kind = "error") {
  const box = el("div", { class: "flash " + kind, role: "status", text: message });
  container.prepend(box);
  setTimeout(() => box.remove(), 6000);
}

function navLink(href, text, attrs) {
  const path = location.pathname === "/index.html" ? "/" : location.pathname;
  const current = path === href;
  return el("a", { href, text, ...(current ? { "aria-current": "page" } : {}), ...(attrs || {}) });
}

function closeMenu(toggle) {
  document.body.classList.remove("menu-abierto");
  if (toggle) toggle.setAttribute("aria-expanded", "false");
}

async function renderHeader() {
  const header = document.getElementById("site-header");
  if (!header) return;
  const user = await Store.currentUser();
  const toggle = el("button", { class: "menu-boton", type: "button", "aria-label": "Menú", "aria-expanded": "false" },
    el("span", { class: "barras", "aria-hidden": "true" }, el("i"), el("i"), el("i")));
  const links = el("div", { class: "nav-links" },
    navLink("/", "Catálogo"),
    user ? [
      navLink("/cart.html", "Carrito"),
      navLink("/orders.html", "Pedidos"),
      navLink("/profile.html", user.name),
      user.role === "admin" ? navLink("/admin", "Admin") : null,
      el("button", { class: "link", type: "button", text: "Salir", onclick: logout }),
    ] : [
      navLink("/login.html", "Ingresar"),
      navLink("/register.html", "Crear cuenta", { class: "btn small" }),
    ],
  );
  toggle.addEventListener("click", () => {
    const open = document.body.classList.toggle("menu-abierto");
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
  });
  links.addEventListener("click", (e) => { if (e.target.closest("a")) closeMenu(toggle); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(toggle); });
  const nav = el("nav", { class: "nav" },
    el("a", { href: "/", class: "brand", "aria-label": "Toses, inicio", text: "toses" }),
    links,
    toggle,
  );
  header.replaceChildren(nav);
  renderFooter(user);
  return user;
}

function renderFooter(user) {
  if (document.getElementById("site-footer")) return;
  const footer = el("footer", { class: "pie", id: "site-footer" },
    el("div", { class: "pie-tarjetas" },
      el("a", { class: "pie-tarjeta", href: "/" },
        el("span", { class: "etiqueta", text: "Catálogo" }),
        el("span", { class: "pie-flecha", "aria-hidden": "true" }),
        el("strong", { text: "El mostrador, abierto." }),
        el("span", { text: "Barbijos, jarabes y cuidado bucal, con el precio a la vista." })),
      el("a", { class: "pie-tarjeta", href: user ? "/profile.html" : "/login.html" },
        el("span", { class: "etiqueta", text: "Cuenta" }),
        el("span", { class: "pie-flecha", "aria-hidden": "true" }),
        el("strong", { text: "Pedidos en un lugar." }),
        el("span", { text: "Dirección, carrito y reseñas quedan en tu cuenta." })),
    ),
    el("p", { class: "pie-marca", text: "toses" }),
    el("div", { class: "pie-fila" },
      el("p", { text: "Cuidado cotidiano para la tos y la boca." }),
      el("p", { text: "Venta libre · farmacia habilitada" }),
    ),
  );
  document.body.append(footer);
}

async function logout() {
  try { await Store.post("/api/auth/sign-out", {}); } catch {}
  Store.resetSession();
  location.assign("/");
}

function requireLogin(user) {
  if (!user) {
    location.assign("/login.html?next=" + encodeURIComponent(location.pathname + location.search));
    return false;
  }
  return true;
}
