# Toses Store: e-commerce seguro (hackathon de ciberseguridad)

Express 5 + TypeScript (strict) · Neon Postgres · Drizzle · Better Auth (self-hosted, sesiones server-side) · Mercado Pago Checkout Pro (Orders API) · Vercel.

- **Deploy paso a paso (Neon, Mercado Pago, variables de Vercel): [DEPLOY.md](DEPLOY.md)**
- Frontend: páginas estáticas + JS vanilla en el **mismo origen** (sin build). Todo el DOM se arma con `textContent`/`createElement` (no hay `innerHTML`) y no hay scripts inline, así que la CSP es `script-src 'self'`.

## Estructura

```
src/
  index.ts            entrypoint de Vercel (export default app)
  dev-server.ts       servidor local (sirve /public)
  http.ts             ensamblado: headers → rate limit → Better Auth → webhook → json → rutas → 404 → errores
  config.ts           variables de entorno validadas con zod (fail closed)
  auth/               Better Auth (config, argon2id, contraseñas comunes)
  middleware/         requireAuth, requireRole, csrfProtection, validate, rateLimit (store Postgres), errorHandler, securityHeaders, route()
  products/ reviews/ cart/ coupons/ checkout/ orders/ profile/ admin/
  payments/           cliente MP (Orders API), webhook firmado, verificación server-to-server
  db/                 schema Drizzle (+ tablas de Better Auth) y pool
drizzle/              migraciones SQL versionadas
scripts/              migrate, create-app-role (mínimo privilegio), seed
public/               HTML/CSS/JS estáticos (en Vercel los sirve la CDN con los headers de vercel.json)
tests/                tests de seguridad (sección 8) + unitarios
```

## Levantar en local

Requisitos: Node ≥ 22 y Docker (o una branch `dev` de Neon).

```bash
npm ci
docker run -d --name toses-pg -e POSTGRES_USER=neondb_owner -e POSTGRES_PASSWORD=ownerpass \
  -e POSTGRES_DB=neondb -p 55432:5432 postgres:17-alpine
cp .env.example .env    # completar (ver comentarios; para local los MP_* pueden ser placeholders)
npm run db:migrate && npm run db:roles && npm run db:seed
npm run dev             # http://localhost:3000
npm test                # crea la base toses_test en el mismo Postgres, MP mockeado
```

En local, `DATABASE_URL` apunta a `app_user@localhost:55432` y `DATABASE_URL_MIGRATIONS` a `neondb_owner@localhost:55432`.

## Tests (`npm test`): 64 casos

| Sección 8 | Qué se prueba |
|---|---|
| 1 SQLi | `' OR '1'='1`, `'; DROP TABLE users;--`, comodines LIKE literales, `sort` inyectado → 400, paginación con tope |
| 2/3 XSS | reseña/dirección con payload se devuelven literales en JSON; escaneo estático: sin `innerHTML`/`eval`/`document.write`/scripts inline |
| 4 CSRF | sin token, token de otro usuario, `Origin` ajeno, `Sec-Fetch-Site: cross-site` → 403; login desde otro origen → 403; sin CORS |
| 5 IDOR | B no ve el pedido de A ni edita/borra su reseña (404) |
| 6 Privilegios | registro con `role: admin` → 400; cliente → 403 en todo `/admin`; endpoints de auth no usados → 404 |
| 7 Precios | `price`/`total` en el body → 400; cantidades `-5, 0, 1.5, 1e9, "2"` → 400; total calculado con precios de la DB |
| 8 Cupones | inválido y vencido dan el mismo error; total nunca negativo; fuerza bruta → 429 |
| 9 Pagos | webhook sin firma, con firma inválida o con `ts` viejo → 401; `data.id` raro → 400; MP no aprobado / monto distinto / otra `external_reference` → sigue pendiente; aprobado → `paid`; repetido → idempotente |
| 10 Sesión | cookie `HttpOnly`+`SameSite=Lax` con prefijo propio; token nuevo en cada login; cookie vieja tras logout → 401; cambio de contraseña revoca otras sesiones |
| 11 Brute force | 6.º fallo por email+IP → 429; un atacante no puede bloquear a la víctima desde otra IP; 21.º fallo por email desde IPs distintas → 429; misma respuesta si el email no existe |
| 12 Upload | `.php` renombrado, SVG con script → 400; 3 MB → 413; PNG válido → WebP con `nosniff`; CRUD admin auditado |
| 13 Headers | CSP sin `unsafe-*`, HSTS, `nosniff`, `frame-ancestors 'none'`, sin `X-Powered-By`; errores sin stack; `/.env`, `/.git`, `/swagger` → 404 |

## Decisiones de seguridad

- **Deny by default**: cada ruta se registra con `route(router, método, path, "public" | "auth" | "admin")`. `auth`/`admin` agregan sesión, `no-store` y CSRF (en métodos que cambian estado). Lo no registrado da 404. Todo `/admin/*` exige rol admin, incluida la propia página del panel, que la sirve Express y no la CDN.
- **Sesiones** opacas de Better Auth en Postgres, cookie `HttpOnly; SameSite=Lax; Secure` (en prod `__Secure-tsx.session_token`), 8 h con renovación por actividad, **sin cookie cache** (logout y cambios de rol inmediatos). Las sesiones de admin expiran a las 2 h. El rol se lee de la DB en cada request (`role` con `input: false`).
- **CSRF**: `SameSite=Lax` + token HMAC atado a la sesión (`X-CSRF-Token`) + `Origin`/`Referer` exacto + Fetch Metadata. Sin CORS.
- **Dinero** en centavos enteros. El cliente solo manda `productId` y `quantity`. El checkout revalida stock, precios y cupón dentro de una transacción con `SELECT … FOR UPDATE` y reservas atómicas (`UPDATE … WHERE stock >= q`).
- **Pagos**: Checkout Pro (los datos de tarjeta nunca pasan por la app). La orden pasa a `paid` solo si el webhook tiene firma válida y no es viejo, **y** la consulta server-to-server a MP confirma `processed/accredited`, la misma `external_reference`, el mismo id de order, el monto exacto y `ARS`. Idempotente por `x-request-id` y por estado.
- **Uploads**: body crudo ≤ 2 MB, tipo por magic bytes (JPEG/PNG/WebP, sin SVG), re-encode con `sharp` a WebP (sin EXIF ni payloads), id aleatorio, guardado en Postgres y servido con `Content-Type` fijo, `nosniff` y CSP `sandbox`.
- **DB**: la app usa `app_user` (solo DML, `audit_log` append-only, sin DDL). Migraciones con el rol dueño, solo desde tu máquina.
- **Logs** JSON sin secretos, con sanitización de `\r\n`; `audit_log` para toda acción de admin.
- **Rate limit** en Postgres (compartido entre instancias serverless), fail closed.

## El repo es público: qué se asumió

- Ninguna defensa depende de que el código sea secreto: sin `BETTER_AUTH_SECRET`, `MP_WEBHOOK_SECRET` y las credenciales (solo en variables de entorno) no se pueden falsificar sesiones, tokens CSRF ni webhooks.
- Los códigos de cupón no están en el repo: el seed los genera al azar (o usa `SEED_COUPON_CODE`).
- Los umbrales de rate limit son visibles, así que el bloqueo de login está pensado para que no se pueda usar para dejar afuera a un usuario.
- Las credenciales de `vitest.config.ts` y `ownerpass` son solo para tests y Docker local.
- En GitHub: activá *Secret scanning*, *Push protection*, *Dependabot alerts* y protegé `main`. Si alguna vez se commitea un secreto, rotalo (queda en el historial).

## Diferencias con el prompt (verificadas contra las versiones instaladas)

| Tema | Qué cambió y por qué |
|---|---|
| Cookie `__Host-` | Better Auth 1.7.30 no lo soporta: en producción usa `__Secure-` + prefijo propio (`tsx`). |
| Origin check de Better Auth | Se saltea si el request **no trae cookies**, lo que deja abierto un *login CSRF*. Agregamos nuestro chequeo de `Origin`/Fetch Metadata a todo POST de `/api/auth/*` (hay test). |
| Endpoints de Better Auth | Allowlist en Express (`sign-up/email`, `sign-in/email`, `sign-out`, `get-session`, `change-password`) + `disabledPaths` para el resto. |
| Rate limit de login | **Email + IP**: 5 fallos / 15 min → 429. **Solo email**: 20 fallos / 15 min (fuerza bruta distribuida). **Solo IP**: 10 requests / 15 min (Better Auth). Un bloqueo solo por email permitiría que un atacante dejara afuera al admin o al mentor con 5 intentos; así, la víctima sigue entrando desde su IP salvo un ataque distribuido grande. |
| Registro | `autoSignIn: false`: el registro responde igual exista o no el email (anti enumeración); el frontend hace login después. |
| argon2 | `@node-rs/argon2` (binarios N-API precompilados, sin node-gyp, más confiable en serverless) con argon2id m=19 MiB, t=2. |
| `notification_url` | La Orders API no la acepta por order: el webhook se configura en el panel de MP. |
| Validador de firma del SDK `mercadopago` 3.7.0 | Lo usamos, pero (a) no pasa `data.id` a minúsculas, como exige la doc, así que lo hacemos antes; y (b) su `toleranceSeconds` asume `ts` en segundos cuando MP lo manda en ms, así que el anti replay (10 min) es propio. |
| Ítems y payer en la order de MP | No se envían: con descuento, la suma de ítems no coincide con `total_amount` (MP lo exige). Se manda el total calculado por el servidor. |
| Consumo del cupón | Se **reserva** atómicamente al crear la orden (`used_count < max_uses`) y se libera si la orden expira o se cancela. Evita la carrera entre dos checkouts. |
| Expiración de órdenes | Perezosa (al hacer checkout o listar pedidos): sin endpoint de cron que exponer. MP expira la order a los 30 min (`PT30M`) y nosotros a los 35. |
| URL de retorno | Página estática que ignora los query params. Para no esperar al webhook, llama a `POST /me/orders/:id/refresh-payment` (CSRF), que consulta a MP con las mismas verificaciones. |
| CSP con nonce | No hace falta: no hay ningún script inline, así que `script-src 'self'` es más estricta. |
| Imágenes | El filesystem de Vercel es efímero: se guardan en Postgres (`bytea`). |
| helmet | Reemplazado por headers explícitos en `src/middleware/security-headers.ts`: el builder de Vercel resuelve los tipos de helmet como CJS y el typecheck fallaba. Mismos headers, una dependencia menos. |
| Upload | Body crudo (`express.raw`) en vez de multipart: una dependencia menos (sin multer). |
| `npm audit` | 0 altas o críticas. Quedan 4 moderadas, todas una misma cadena: `drizzle-kit` → `@esbuild-kit` → `esbuild` ≤ 0.24 (GHSA-67mh-4wv8-2f99, afecta al *dev server* de esbuild). `drizzle-kit` entra como peer opcional de `better-auth`, pero la app nunca lo importa ni levanta ese servidor, así que no es alcanzable en runtime. El "fix" que propone npm baja `drizzle-kit` a 0.18 (rompe migraciones). |
| `statement_timeout` | No se pasa como parámetro de conexión (el pooler de Neon lo rechaza); se usa `query_timeout` del cliente. |

Catálogo de higiene con productos reales y fotos (barbijos, jarabes, productos bucales): `npm run db:seed:catalog` (ver DEPLOY.md).
