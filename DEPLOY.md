# Guía de deploy: Neon + Mercado Pago (sandbox) + Vercel

Orden recomendado: **1. Neon → 2. Mercado Pago → 3. Vercel → 4. Webhook de MP → 5. Verificación**.
Todo lo que dice "en tu máquina" se corre desde la carpeta del proyecto con un `.env` local.

---

## 1. Neon (base de datos)

### 1.1 Crear el proyecto y las branches

1. En <https://console.neon.tech> → **New project**.
   - Postgres 17.
   - **Región**: elegí la misma zona que la región de funciones de Vercel (p. ej. `AWS São Paulo (sa-east-1)` + Vercel `gru1`, o `AWS US East (us-east-1)` + Vercel `iad1`). Si quedan lejos, cada query suma latencia.
2. La branch por defecto (`main`, `production` en proyectos nuevos) va a ser **la que se expone en la hackathon**.
3. Creá una segunda branch **`dev`** (Branches → New branch, desde `main`) para desarrollo y para probar ataques propios. **Nunca** ataques la branch productiva.

### 1.2 Connection strings que vas a necesitar

En **Connect** (botón arriba a la derecha), para la branch productiva:

| Para qué | Rol | Host | Dónde se usa |
|---|---|---|---|
| Migraciones, roles, seed | `neondb_owner` (dueño) | **directo** (sin `-pooler`) | Solo en tu `.env` local como `DATABASE_URL_MIGRATIONS` |
| La app en Vercel | `app_user` (se crea en 1.3) | **pooled** (con `-pooler`) | Variable `DATABASE_URL` en Vercel |

Ejemplo del string directo del dueño (copialo de la consola, con *Connection pooling* **desactivado**):

```
postgresql://neondb_owner:XXXX@ep-cool-name-123456.sa-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
```

### 1.3 Migrar, crear el rol de mínimo privilegio y cargar el seed (en tu máquina)

Completá tu `.env` local (copiá `.env.example`):

```bash
DATABASE_URL_MIGRATIONS=postgresql://neondb_owner:XXXX@ep-...aws.neon.tech/neondb?sslmode=require&channel_binding=require
APP_DB_ROLE=app_user
APP_DB_PASSWORD=<openssl rand -base64 32 | tr -d '/+='>
# DATABASE_URL la armás en el paso 3 de abajo; para el seed ya hace falta:
DATABASE_URL=postgresql://app_user:<APP_DB_PASSWORD>@ep-...-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require
ADMIN_EMAIL=<email del admin, que no sea obvio (nada de admin@...)>
ADMIN_PASSWORD=<>= 12 caracteres, no reutilizada>
BETTER_AUTH_SECRET=<el mismo que vas a poner en Vercel>
BETTER_AUTH_URL=https://<tu-proyecto>.vercel.app
APP_BASE_URL=https://<tu-proyecto>.vercel.app
MP_ACCESS_TOKEN=<cualquier valor no vacío alcanza para el seed>
MP_WEBHOOK_SECRET=<idem, >= 16 caracteres>
```

Después:

```bash
npm ci
npm run db:migrate   # 1) crea las tablas (rol dueño)
npm run db:roles     # 2) crea app_user: solo SELECT/INSERT/UPDATE/DELETE, sin DDL; audit_log append-only
npm run db:seed      # 3) 12 productos, 2 cupones con códigos aleatorios (se imprimen UNA vez) y el admin
```

> 🔑 **Cupones**: el repo es público, así que los códigos no están en el código. El seed los genera al azar (`BIEN-XXXXXXXXXX`, 50 bits) y los imprime una sola vez: guardalos. Si querés elegir el válido, definí `SEED_COUPON_CODE` (8 a 32 caracteres `A-Z 0-9 _ -`) antes del seed. Solo se crean si la tabla `coupons` está vacía.
>
> 👤 **Admin**: usá un email que no se pueda adivinar. El bloqueo de login es público (está en el código), aunque está diseñado para que un atacante no pueda dejarte afuera (ver README).

> ⚠️ **No crees `app_user` desde la Console de Neon.** Los roles creados por la Console o la API quedan como miembros de `neon_superuser` (pueden crear bases, roles, etc.). `npm run db:roles` lo crea por SQL con `NOSUPERUSER NOCREATEDB NOCREATEROLE`.
>
> Si más adelante agregás tablas: `npm run db:generate` → `npm run db:migrate` → `npm run db:roles` (para darle permisos sobre las tablas nuevas).

Repetí 1.3 contra la branch `dev` (con su propio connection string) si querés una copia de pruebas.

### 1.4 Opcional pero recomendado

- **Protected branch** en la branch productiva (Settings → Branches) para evitar borrarla o resetearla por error.
- **IP Allow** no sirve con Vercel (las IPs de salida son dinámicas), así que la defensa es el rol de mínimo privilegio + TLS.

---

## 2. Mercado Pago (credenciales de PRUEBA)

La tienda ya integra **Checkout Pro con redirección** y la **Orders API** (`POST /v1/orders` desde el backend). No uses Checkout API ni Bricks: el formulario de tarjeta quedaría en este origen y chocaría con la CSP `script-src 'self'`.

### 2.0 Crear la aplicación con el MCP (recomendado)

`create_application` solo funciona con OAuth de tu cuenta. Este chat es un Cloud Agent y **no** lee el MCP del IDE ni [`.cursor/mcp.json`](.cursor/mcp.json) (ese archivo sirve para el IDE y el CLI).

1. En [cursor.com/agents](https://cursor.com/agents), menú **MCP**, agregá un servidor HTTP con la URL `https://mcp.mercadopago.com/mcp`.
2. Conectalo y, en Mercado Pago, país **Argentina**, autorizá el acceso.
3. Dejalo activado para este agente y volvé a escribirle. Recién ahí puede crear la aplicación **Toses Store** (`online_payments` + `checkout_pro`), guardar el Access Token de prueba solo en tu `.env` y configurar el webhook del tópico **Order**.

El alta manual de abajo queda como alternativa si no podés conectar el MCP.

1. Entrá a <https://www.mercadopago.com.ar/developers/panel/app> con tu cuenta **real** de MP → **Crear aplicación**.
   - Tipo de pago: **Pagos online** → **Checkout Pro**. Si te pregunta la API, elegí **Orders**.
2. En la aplicación → **Credenciales de prueba** → copiá el **Access Token** → va a `MP_ACCESS_TOKEN`.
   No hace falta la *Public Key*: con Checkout Pro no cargamos JS de Mercado Pago.
3. **Cuentas de prueba** (Tus integraciones → Cuentas de prueba): creá una de **Vendedor** y una de **Comprador** (país Argentina). Guardá usuario y contraseña de cada una.
4. El webhook se configura en el paso 4, cuando ya tengas la URL de Vercel.

Para pagar en el sandbox: abrí el checkout en una ventana de incógnito, logueate en Mercado Pago con la **cuenta compradora de prueba** y usá una tarjeta de prueba de la documentación (Checkout Pro → Pruebas). Por ejemplo, Mastercard `5031 7557 3453 0604`, CVV `123`, vencimiento `11/30`, titular **`APRO`** (aprobado) u **`OTHE`** (rechazado), DNI `12345678`.

---

## 3. Vercel

### 3.1 Importar el proyecto

1. Subí el repo a GitHub (el `.env` está en `.gitignore`: verificá con `git status` que no aparezca).
2. <https://vercel.com/new> → importá el repo. Vercel detecta **Express** solo (entrypoint `src/index.ts`, estáticos en `public/`).
   - Build Command: el default (`npm run build`, que hace typecheck).
   - Install Command: el default (`npm install`/`npm ci` con el `package-lock.json`).
3. **Settings → Functions → Function Region**: la misma región que Neon (p. ej. `gru1` São Paulo o `iad1` Washington).
4. Node.js: 22.x o superior (Settings → General → Node.js Version).

### 3.2 Variables de entorno (Settings → Environment Variables)

Cargalas en el entorno **Production** y marcalas como **Sensitive**.

| Variable | Valor | Notas |
|---|---|---|
| `NODE_ENV` | `production` | Activa cookies `Secure`, exige `https` y `sslmode=require`. |
| `APP_BASE_URL` | `https://<tu-proyecto>.vercel.app` | Sin barra final. Es el único origen aceptado (CSRF/Origin). Si usás dominio propio, va ese. |
| `BETTER_AUTH_URL` | igual que `APP_BASE_URL` | `baseURL` fijo de Better Auth (no se infiere de headers). |
| `BETTER_AUTH_SECRET` | salida de `openssl rand -base64 48` | ≥ 32 bytes. Firma sesiones y deriva la clave CSRF. Si lo cambiás, se invalidan todas las sesiones. |
| `DATABASE_URL` | `postgresql://app_user:<APP_DB_PASSWORD>@ep-xxx-pooler.<region>.aws.neon.tech/neondb?sslmode=require&channel_binding=require` | **Rol `app_user` + host `-pooler`.** Nunca el `neondb_owner`. |
| `MP_ACCESS_TOKEN` | Access Token **de prueba** | Solo backend. |
| `MP_WEBHOOK_SECRET` | Clave secreta del webhook (paso 4) | Para validar `x-signature`. |

**No** van en Vercel: `DATABASE_URL_MIGRATIONS`, `APP_DB_ROLE`, `APP_DB_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SEED_COUPON_CODE`. Solo se usan desde tu máquina; si estuvieran en Vercel, el runtime tendría credenciales con permisos de DDL que no necesita.

> ⚠️ **No instales la integración "Neon" del Marketplace de Vercel** (o si ya está, sacala del proyecto): inyecta automáticamente `DATABASE_URL` con el rol **dueño** y pisaría la tuya. También crea branches por cada preview.

> ⚠️ **Preview deployments**: tienen otra URL, así que el chequeo de `Origin` los rechaza (y no deberían compartir la DB productiva). Dejá las variables solo en *Production* y activá **Deployment Protection** (Settings → Deployment Protection → Vercel Authentication) para que los previews no sean públicos.

Después de cargar las variables: **Deployments → … → Redeploy** (las variables se leen al arrancar).

### 3.3 Si la app no arranca

La app **falla cerrada** si falta una variable: en *Runtime Logs* vas a ver `Configuración inválida en variables de entorno: <NOMBRES>` (sin valores). Corregí y redeployá.

---

## 4. Webhook de Mercado Pago

1. MP → tu aplicación → **Webhooks → Configurar notificaciones**.
2. Arriba, el switch en **Modo de prueba**.
3. URL: `https://<tu-proyecto>.vercel.app/webhooks/mercadopago`
4. Evento: **Order (Mercado Pago)**. Guardar.
5. Se genera la **Clave secreta**: copiala a `MP_WEBHOOK_SECRET` en Vercel y **redeployá**.
6. Probalo con **Simular notificación**. Como el `data.id` simulado no corresponde a una orden nuestra, lo esperable es `200` y en los logs de Vercel `webhook.processed` con `outcome: unknown_order` (o `401` si la clave no coincide).

> La Orders API **no acepta `notification_url` por orden**: la URL del webhook se configura solamente acá.
> Si una notificación se demora, la página de retorno le pide al backend que consulte a MP por su cuenta (`POST /me/orders/:id/refresh-payment`), con las mismas verificaciones.

Para probar el webhook **en local** usá un túnel HTTPS (p. ej. `cloudflared tunnel --url http://localhost:3000` o `ngrok http 3000`), poné esa URL en el modo de prueba del webhook y en `APP_BASE_URL`/`BETTER_AUTH_URL` de tu `.env`.

---

## 5. Verificación post-deploy (recorrido del mentor)

```bash
BASE=https://<tu-proyecto>.vercel.app
curl -sI $BASE/ | grep -iE "content-security|strict-transport|x-frame|x-content-type"
curl -sI "$BASE/products" | grep -iE "content-security|x-powered-by"   # sin X-Powered-By
curl -s -o /dev/null -w "%{http_code}\n" $BASE/admin                    # 401
curl -s -o /dev/null -w "%{http_code}\n" $BASE/.env                     # 404
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$BASE/webhooks/mercadopago?data.id=ORD123456789012&type=order" -H "x-request-id: 12345678-aaaa"   # 401
```

Y en el navegador, en este orden:

1. Registro → login → logout → volver a entrar.
2. Catálogo: búsqueda, filtro por categoría y precio, orden.
3. Detalle de producto.
4. Perfil: cargar la dirección de envío.
5. Carrito: agregar, cambiar cantidad, quitar.
6. El cupón válido que imprimió el seed (requiere subtotal ≥ $10.000) aplica 10%; el vencido es rechazado con el mismo mensaje que uno inexistente.
7. Checkout → pagar en el sandbox con la cuenta compradora de prueba → volver → "¡Pago confirmado!".
8. Mis pedidos: aparece como **Pagado**, con la dirección copiada.
9. Reseña con `<img src=x onerror=alert(1)>`: se ve literal.
10. Admin (`/admin` con el usuario del seed): alta con imagen, cambio de precio, baja, ver todos los pedidos, marcar como enviado.

Y en <https://securityheaders.com> con tu URL debería dar **A** o mejor.

---

## Resumen: qué va dónde

| Variable | `.env` local | Vercel (Production) |
|---|:-:|:-:|
| `NODE_ENV` | `development` | `production` |
| `APP_BASE_URL` / `BETTER_AUTH_URL` | ✓ | ✓ |
| `BETTER_AUTH_SECRET` | ✓ | ✓ |
| `DATABASE_URL` (app_user, pooled) | ✓ | ✓ |
| `MP_ACCESS_TOKEN` / `MP_WEBHOOK_SECRET` | ✓ | ✓ |
| `DATABASE_URL_MIGRATIONS` (owner, directo) | ✓ | ✗ |
| `APP_DB_ROLE` / `APP_DB_PASSWORD` | ✓ | ✗ |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | ✓ | ✗ |
| `SEED_COUPON_CODE` (opcional) | ✓ | ✗ |

---

## Catálogo: Barbijos, Jarabes para la tos y Productos bucales

`npm run db:seed:catalog` carga **22 productos reales** (marca y presentación reales, con foto) en tres categorías nuevas: `barbijos`, `jarabes` y `productos bucales`.

**Precios de referencia (consultados el 12/12/2026, en ARS, tal como se mostraban en cada tienda online).** La URL exacta de cada producto está en `scripts/seed-catalog.ts` (campo `source`). Cambian seguido: revisalos antes de vender.

| Barbijos | Precio | Fuente |
|---|---|---|
| Barbijo 3M 9502+ N95 (unidad) | $2.710,01 | Abastecedora del Sur (precio de lista, IVA incluido; stock sin confirmar en la fuente) |
| Barbijos Farmacity tricapa celeste x 50 un | $10.890 | Farmacity |
| Barbijos Farmacity N95 blanco x 5 un | $1.925 | Farmacity (precio de oferta (lista $2.750)) |
| Atom Protect barbijo Conicet niños 6 a 9 años x 5 un | $2.713 | Farmacity |
| Barbijo STOPER antibacterial reutilizable x 2 un | $2.359,52 | Farmaonline |

| Jarabes (venta libre) | Precio | Fuente |
|---|---|---|
| Pulmosan Pediátrico jarabe para la tos infantil x 120 ml | $17.499 | Farmacity |
| Pulmosan Forte jarabe para la tos x 120 ml | $17.999 | Farmacity |
| Pulmosan Ultra jarabe para la tos espesa x 120 ml | $18.499 | Farmacity |
| Tavinex jarabe expectorante x 100 ml | $14.138 | Farmacity |
| Bisolvon adultos jarabe x 125 ml | $18.396 | Farmacity |
| Expectosan antitusivo jarabe x 120 ml | $22.400 | Farmacity |
| Tukol jarabe expectorante miel y tomillo x 150 ml | $18.900 | Farmacity (sin stock en Farmacity al 12/12/2026) |

| Productos bucales | Precio | Fuente |
|---|---|---|
| Listerine Freshburst enjuague bucal x 500 ml | $8.033 | Farmacity |
| Listerine Total Care Extra Menta enjuague bucal x 500 ml | $9.739 | Farmacity |
| Colgate Plax Menta Fresca enjuague bucal x 500 ml | $8.075 | Farmacity |
| Caramelos Halls miel con menta x 25,65 g | $1.315 | Farmacity |
| Collubiazol N spray bucal x 45 ml | $23.112 | Farmacity |
| Pasta dental Sensodyne Protección Completa x 140 g | $12.133 | Farmacity |
| Pasta dental Colgate Triple Acción x 180 g | $7.990 | Farmacity |
| Cepillo dental Oral-B Complete 40 | $5.100 | Farmacity |
| Cepillo dental Sensodyne Complete Care Soft | $5.320 | Farmacity (precio de oferta (lista $7.094)) |
| Hilo dental Farmacity encerado menta x 50 m | $2.540 | Farmacity |

> ⚠️ **Placeholders:** el **stock** es un valor de ejemplo. Los precios son de referencia, no precios del cliente.
>
> ⚠️ **Fotos:** son las fotos de producto de las tiendas de origen (reducidas a 800 px, WebP, en `scripts/catalog-images/`). Confirmar con el cliente el derecho de uso o reemplazarlas por fotos propias desde el admin.
>
> ⚠️ **Medicamentos:** los jarabes (y el spray Collubiazol) figuran como *venta libre* en la farmacia de origen; en Argentina su venta requiere una farmacia habilitada. Validarlo con el cliente antes de publicarlos. No se incluyó ningún medicamento de venta bajo receta.

**Cómo correrlo** (desde la carpeta del proyecto, con `npm ci` hecho):

1. En `.env`, poné en `DATABASE_URL_MIGRATIONS` el connection string **directo** (sin `-pooler`) del rol dueño de la branch de Neon donde querés cargarlo (por ejemplo la branch `dev`). Si no está definida, el script usa `DATABASE_URL`.
2. Ejecutá:

   ```bash
   npm run db:seed:catalog
   # si antes cargaste la primera versión (productos genéricos sin marca), además desactivalos:
   npm run db:seed:catalog -- --retire-placeholders
   ```

3. El script imprime cuántos productos creó, cuántos ya existían y cuántas imágenes cargó.

Es **idempotente**: cada producto se identifica por su nombre; si ya existe no se modifica (no pisa precios, stock ni cambios del admin), salvo que no tenga imagen: en ese caso se le asigna la del catálogo. Las imágenes se guardan en la tabla `product_images` como WebP (igual que las que sube el admin). No borra los productos del seed original. `--retire-placeholders` solo pone `active = false` a los 19 productos genéricos de la primera versión (no los borra, por si tienen pedidos). Las categorías nuevas ya están habilitadas en el filtro del catálogo y en el admin.
