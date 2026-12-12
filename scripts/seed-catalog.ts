// Catálogo de higiene: Barbijos, Jarabes para la tos y Productos bucales.
//
// Inserta los productos del catálogo nuevo en la tabla `products`. Idempotente:
// un producto se identifica por su nombre; si ya existe, no se toca (no pisa
// precio, stock ni cambios hechos desde el admin). Se puede correr las veces
// que haga falta.
//
// Correr desde tu máquina, con el rol dueño (o app_user, que tiene INSERT):
//   npm run db:seed:catalog
//
// Usa DATABASE_URL_MIGRATIONS (rol dueño, host directo). Si no está definida,
// usa DATABASE_URL. Para apuntar a una branch de Neon, poné en .env el
// connection string de ESA branch.
import "../src/load-env.js";
import pg from "pg";

type CatalogItem = {
  name: string;
  description: string;
  category: "barbijos" | "jarabes" | "productos bucales";
  /** Precio en centavos de ARS (ej. 4_500_00 = $4.500,00). */
  priceCents: number;
  stock: number;
};

// ---------------------------------------------------------------------------
// ⚠️  PRECIOS Y STOCK SON VALORES DE EJEMPLO (placeholder).
//     Revisalos y ajustalos antes de usar el catálogo en producción.
//     priceCents va en centavos: 4_500_00 = $4.500,00.
//     Las imágenes quedan en NULL: la tienda muestra /assets/placeholder.svg.
//     Los productos se crean activos (active = true, el default).
// ---------------------------------------------------------------------------
const CATALOG: CatalogItem[] = [
  // --- Barbijos -------------------------------------------------------------
  { name: "Barbijo quirúrgico tricapa (caja x 50)", description: "Barbijos descartables de tres capas con ajuste nasal. Caja de 50 unidades.", category: "barbijos", priceCents: 6_500_00, stock: 80 },
  { name: "Barbijo N95", description: "Respirador N95 con alta eficiencia de filtración de partículas.", category: "barbijos", priceCents: 2_800_00, stock: 60 },
  { name: "Barbijo KN95 (pack x 10)", description: "Barbijos KN95 de cinco capas con elástico para las orejas. Pack de 10 unidades.", category: "barbijos", priceCents: 7_900_00, stock: 50 },
  { name: "Barbijo tricapa infantil (caja x 50)", description: "Barbijos tricapa de tamaño infantil, con estampados. Caja de 50 unidades.", category: "barbijos", priceCents: 7_200_00, stock: 40 },
  { name: "Barbijo de tela reutilizable", description: "Barbijo de tela lavable con bolsillo para filtro.", category: "barbijos", priceCents: 1_900_00, stock: 70 },

  // --- Jarabes para la tos --------------------------------------------------
  { name: "Jarabe expectorante 120 ml", description: "Jarabe para la tos con flema, ayuda a expulsar las secreciones.", category: "jarabes", priceCents: 5_400_00, stock: 35 },
  { name: "Jarabe antitusivo 120 ml", description: "Jarabe para la tos seca e irritativa.", category: "jarabes", priceCents: 5_600_00, stock: 35 },
  { name: "Jarabe para la tos infantil 100 ml", description: "Jarabe formulado para niños. Consultá la edad mínima en el envase.", category: "jarabes", priceCents: 4_900_00, stock: 30 },
  { name: "Jarabe con miel y propóleo 150 ml", description: "Jarabe a base de miel y propóleo para aliviar la garganta irritada.", category: "jarabes", priceCents: 6_200_00, stock: 25 },
  { name: "Jarabe para la tos nocturno 120 ml", description: "Jarabe para aliviar la tos durante la noche.", category: "jarabes", priceCents: 5_800_00, stock: 25 },

  // --- Productos bucales ----------------------------------------------------
  { name: "Enjuague bucal menta 500 ml", description: "Enjuague bucal sabor menta, sin alcohol.", category: "productos bucales", priceCents: 4_300_00, stock: 45 },
  { name: "Enjuague bucal antiséptico 250 ml", description: "Enjuague bucal antiséptico para el cuidado de encías.", category: "productos bucales", priceCents: 5_100_00, stock: 40 },
  { name: "Pastillas para la garganta miel y limón (x 9)", description: "Pastillas para aliviar el dolor y la irritación de garganta.", category: "productos bucales", priceCents: 2_200_00, stock: 90 },
  { name: "Spray bucal menta 15 ml", description: "Spray refrescante para el aliento, tamaño bolsillo.", category: "productos bucales", priceCents: 3_100_00, stock: 50 },
  { name: "Pasta dental con flúor 90 g", description: "Pasta dental con flúor para la protección contra caries.", category: "productos bucales", priceCents: 2_900_00, stock: 80 },
  { name: "Pasta dental blanqueadora 90 g", description: "Pasta dental para remover manchas superficiales.", category: "productos bucales", priceCents: 3_800_00, stock: 60 },
  { name: "Cepillo dental cerdas suaves", description: "Cepillo dental de cerdas suaves con mango ergonómico.", category: "productos bucales", priceCents: 2_400_00, stock: 75 },
  { name: "Cepillo dental infantil", description: "Cepillo dental de cabezal chico y cerdas extra suaves para niños.", category: "productos bucales", priceCents: 2_100_00, stock: 55 },
  { name: "Hilo dental encerado 50 m", description: "Hilo dental encerado con sabor menta.", category: "productos bucales", priceCents: 2_600_00, stock: 65 },
];

const url = process.env.DATABASE_URL_MIGRATIONS ?? process.env.DATABASE_URL;
if (!url) throw new Error("Falta DATABASE_URL_MIGRATIONS (o DATABASE_URL)");

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("begin");
  let created = 0;
  let existing = 0;
  for (const p of CATALOG) {
    // Sin constraint UNIQUE en products.name: se inserta solo si no hay otro
    // producto con el mismo nombre.
    const r = await client.query(
      `insert into products (name, description, category, price_cents, stock, image_id, active)
       select $1::varchar, $2::varchar, $3::varchar, $4::int, $5::int, null, true
       where not exists (select 1 from products where name = $1::varchar)`,
      [p.name, p.description, p.category, p.priceCents, p.stock],
    );
    if (r.rowCount === 1) created++;
    else existing++;
  }
  await client.query("commit");
  console.log(`Catálogo: ${created} productos creados, ${existing} ya existían (sin cambios).`);
  const summary = await client.query(
    `select category, count(*)::int as n from products where category = any($1::text[]) group by category order by category`,
    [["barbijos", "jarabes", "productos bucales"]],
  );
  for (const row of summary.rows) console.log(`  ${row.category}: ${row.n}`);
} catch (e) {
  await client.query("rollback").catch(() => {});
  throw e;
} finally {
  await client.end();
}
