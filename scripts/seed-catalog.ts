// Catálogo de higiene con productos REALES: Barbijos, Jarabes para la tos y Productos bucales.
//
// Inserta en `products` los productos de abajo con su foto (se guarda en `product_images`
// como WebP, igual que las imágenes que sube el admin). Idempotente: un producto se
// identifica por su nombre; si ya existe no se toca (no pisa precio, stock ni cambios del
// admin). Si existe pero no tiene imagen, se le asigna la de este catálogo.
//
// Correr desde tu máquina, con el rol dueño (o app_user, que tiene INSERT/UPDATE):
//   npm run db:seed:catalog
//   npm run db:seed:catalog -- --retire-placeholders   # además desactiva los 19 productos genéricos
//                                                      # de la primera versión de este script (si se cargaron)
//
// Usa DATABASE_URL_MIGRATIONS (rol dueño, host directo). Si no está definida, usa DATABASE_URL.
//
// ⚠️  PRECIOS: son precios de REFERENCIA tomados de tiendas online argentinas el 12/12/2026
//     (ver `source`: tienda, URL y precio tal como se mostraba). Cambian seguido: revisalos antes
//     de vender. El STOCK es un valor de ejemplo (placeholder).
// ⚠️  FOTOS: son las fotos de producto de las tiendas de origen, reducidas a 800 px WebP
//     (scripts/catalog-images/). Confirmar con el cliente el derecho de uso.
// ⚠️  Los jarabes figuran como "venta libre" en la farmacia de origen. En Argentina la venta de
//     medicamentos requiere una farmacia habilitada: validar con el cliente antes de publicarlos.
import "../src/load-env.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

type CatalogItem = {
  name: string; // <= 120 caracteres
  description: string; // <= 2000 caracteres
  category: "barbijos" | "jarabes" | "productos bucales";
  /** Precio en centavos de ARS (ej. 17_499_00 = $17.499,00). */
  priceCents: number;
  stock: number;
  /** Archivo WebP dentro de scripts/catalog-images/ */
  image: string;
  /** De dónde salió el precio de referencia (no se guarda en la base). */
  source: { store: string; url: string; shownPrice: string; note?: string };
};

// Consultado el 12/12/2026. Precios en ARS tal como los mostraba cada tienda.
const CATALOG: CatalogItem[] = [
  // --- Barbijos ----------------------------------------------------
  {
    name: "Barbijo 3M 9502+ N95 (unidad)",
    description: "Respirador descartable plegable 3M 9502+ clase N95, con banda elástica y puente nasal ajustable. Filtra el 95% de las partículas sólidas y líquidas no oleosas. Uso profesional e industrial.",
    category: "barbijos",
    priceCents: 271_001, // $2.710,01 (PLACEHOLDER de referencia)
    stock: 60, // PLACEHOLDER
    image: "3m-9502-n95.webp",
    source: { store: "Abastecedora del Sur", url: "https://abastecedoradelsur.com.ar/productos/9502-n95-unidad-barbijo-3mund1", shownPrice: "$2.710,01", note: "precio de lista, IVA incluido; stock sin confirmar en la fuente" },
  },
  {
    name: "Barbijos Farmacity tricapa celeste x 50 un",
    description: "Barbijos descartables tricapa de color celeste, hipoalergénicos, cómodos y versátiles. Caja de 50 unidades.",
    category: "barbijos",
    priceCents: 1_089_000, // $10.890 (PLACEHOLDER de referencia)
    stock: 80, // PLACEHOLDER
    image: "farmacity-tricapa-celeste-x50.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/barbijos-farmacity-tricapa-celeste-x-50-un/p", shownPrice: "$10.890" },
  },
  {
    name: "Barbijos Farmacity N95 blanco x 5 un",
    description: "Barbijos N95 de cinco capas de protección, hipoalergénicos. Pack de 5 unidades.",
    category: "barbijos",
    priceCents: 192_500, // $1.925 (PLACEHOLDER de referencia)
    stock: 60, // PLACEHOLDER
    image: "farmacity-n95-blanco-x5.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/barbijos-farmacity-n95-blanco-x-5-un/p", shownPrice: "$1.925", note: "precio de oferta (lista $2.750)" },
  },
  {
    name: "Atom Protect barbijo Conicet niños 6 a 9 años x 5 un",
    description: "Barbijo reutilizable de doble capa para niños de 6 a 9 años, de la marca argentina Atom Protect (desarrollo con tecnología del Conicet). Tratamiento antibacteriano, antiviral y antihongos. Pack de 5 unidades.",
    category: "barbijos",
    priceCents: 271_300, // $2.713 (PLACEHOLDER de referencia)
    stock: 40, // PLACEHOLDER
    image: "atom-protect-conicet-ninos-6-9-x5.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/combo-atom-protect-barbijo-conicet-ninos-de-6-a-9-anos-x-5-un/p", shownPrice: "$2.713" },
  },
  {
    name: "Barbijo STOPER antibacterial reutilizable x 2 un",
    description: "Barbijos reutilizables de tela de poliéster respirable, de tres capas y con tratamiento antibacterial. Pack de 2 unidades.",
    category: "barbijos",
    priceCents: 235_952, // $2.359,52 (PLACEHOLDER de referencia)
    stock: 50, // PLACEHOLDER
    image: "stoper-antibacterial-x2.webp",
    source: { store: "Farmaonline", url: "https://www.farmaonline.com/combo-barbijos--stoper-antibacterial-reutilizable-x210000161/p", shownPrice: "$2.359,52" },
  },

  // --- Jarabes para la tos (OTC: "venta libre" según la farmacia de origen) ---
  {
    name: "Pulmosan Pediátrico jarabe para la tos infantil x 120 ml",
    description: "Jarabe expectorante y mucolítico para la tos infantil, apto desde los 2 años. Sin alcohol ni azúcar. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 1_749_900, // $17.499 (PLACEHOLDER de referencia)
    stock: 30, // PLACEHOLDER
    image: "pulmosan-pediatrico-120.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/pulmosan-pediatrico-jarabe-alivio-de-la-tos-infantil-x-120-ml/p", shownPrice: "$17.499" },
  },
  {
    name: "Pulmosan Forte jarabe para la tos x 120 ml",
    description: "Jarabe expectorante y mucolítico de fórmula concentrada para la tos persistente. Sin azúcar. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 1_799_900, // $17.999 (PLACEHOLDER de referencia)
    stock: 30, // PLACEHOLDER
    image: "pulmosan-forte-120.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/jarabe-para-la-tos-pulmosan-forte-x-120-ml/p", shownPrice: "$17.999" },
  },
  {
    name: "Pulmosan Ultra jarabe para la tos espesa x 120 ml",
    description: "Jarabe expectorante y mucolítico de mayor potencia para la tos con flema espesa. Sin azúcar. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 1_849_900, // $18.499 (PLACEHOLDER de referencia)
    stock: 30, // PLACEHOLDER
    image: "pulmosan-ultra-120.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/pulmosan-ultra-jarabe-alivio-para-la-tos-espesa-x-120-ml/p", shownPrice: "$18.499" },
  },
  {
    name: "Tavinex jarabe expectorante x 100 ml",
    description: "Jarabe expectorante con ambroxol, que ayuda a fluidificar y eliminar la flema. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 1_413_800, // $14.138 (PLACEHOLDER de referencia)
    stock: 30, // PLACEHOLDER
    image: "tavinex-100.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/expectorante-tavinex-jarabe-x-100-ml/p", shownPrice: "$14.138" },
  },
  {
    name: "Bisolvon adultos jarabe x 125 ml",
    description: "Jarabe con bromhexina que alivia la tos y el catarro bronquial al fluidificar las secreciones y facilitar la expectoración. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 1_839_600, // $18.396 (PLACEHOLDER de referencia)
    stock: 25, // PLACEHOLDER
    image: "bisolvon-adultos-125.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/jarabe-adulto-bisolvon-x-125-ml/p", shownPrice: "$18.396" },
  },
  {
    name: "Expectosan antitusivo jarabe x 120 ml",
    description: "Jarabe antitusivo para aliviar la tos. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 2_240_000, // $22.400 (PLACEHOLDER de referencia)
    stock: 25, // PLACEHOLDER
    image: "expectosan-antitusivo-120.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/expectorante-expectosan-antitusivo-jarabe-x-120-ml/p", shownPrice: "$22.400" },
  },
  {
    name: "Tukol jarabe expectorante miel y tomillo x 150 ml",
    description: "Jarabe a base de extracto de hiedra (Hedera helix) con miel y tomillo, para la tos seca y la tos con expectoración. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "jarabes",
    priceCents: 1_890_000, // $18.900 (PLACEHOLDER de referencia)
    stock: 20, // PLACEHOLDER
    image: "tukol-miel-tomillo-150.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/jarabe-expectorante-tukol-miel-y-tomillo-x-150-ml/p", shownPrice: "$18.900", note: "sin stock en Farmacity al 12/12/2026" },
  },

  // --- Productos bucales -------------------------------------------
  {
    name: "Listerine Freshburst enjuague bucal x 500 ml",
    description: "Enjuague bucal antibacteriano con frescura intensa. Ayuda a eliminar los gérmenes que causan el mal aliento, la placa y la gingivitis.",
    category: "productos bucales",
    priceCents: 803_300, // $8.033 (PLACEHOLDER de referencia)
    stock: 45, // PLACEHOLDER
    image: "listerine-freshburst-500.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/enjuague-bucal-freshburst-x-500-ml/p", shownPrice: "$8.033" },
  },
  {
    name: "Listerine Total Care Extra Menta enjuague bucal x 500 ml",
    description: "Enjuague bucal multicuidado en presentación familiar de 500 ml, con sabor a menta intensa que prolonga el aliento fresco.",
    category: "productos bucales",
    priceCents: 973_900, // $9.739 (PLACEHOLDER de referencia)
    stock: 45, // PLACEHOLDER
    image: "listerine-total-care-500.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/enjuague-bucal-listerine-total-care-extra-menta-x-500-ml/p", shownPrice: "$9.739" },
  },
  {
    name: "Colgate Plax Menta Fresca enjuague bucal x 500 ml",
    description: "Enjuague bucal sin alcohol, sabor menta, para un aliento fresco todos los días. Para adultos.",
    category: "productos bucales",
    priceCents: 807_500, // $8.075 (PLACEHOLDER de referencia)
    stock: 45, // PLACEHOLDER
    image: "colgate-plax-menta-500.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/enjuague-bucal-plax-fresh-mint-x-500-ml/p", shownPrice: "$8.075" },
  },
  {
    name: "Caramelos Halls miel con menta x 25,65 g",
    description: "Caramelos refrescantes de miel con menta, ideales para suavizar la garganta. Son caramelos, no un medicamento.",
    category: "productos bucales",
    priceCents: 131_500, // $1.315 (PLACEHOLDER de referencia)
    stock: 120, // PLACEHOLDER
    image: "halls-miel-menta.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/caramelos-halls-miel-con-menta-x-25-65-g/p", shownPrice: "$1.315" },
  },
  {
    name: "Collubiazol N spray bucal x 45 ml",
    description: "Spray bucofaríngeo antiséptico con acción anestésica, con pico atomizador para aplicación precisa. Alivia el dolor de garganta. Medicamento de venta libre: leer el prospecto y consultar al médico o farmacéutico.",
    category: "productos bucales",
    priceCents: 2_311_200, // $23.112 (PLACEHOLDER de referencia)
    stock: 30, // PLACEHOLDER
    image: "collubiazol-spray-45.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/spray-bucal-collubiazol-x-45-ml/p", shownPrice: "$23.112" },
  },
  {
    name: "Pasta dental Sensodyne Protección Completa x 140 g",
    description: "Pasta dental de uso diario con protección contra la sensibilidad dental y cuidado bucal completo.",
    category: "productos bucales",
    priceCents: 1_213_300, // $12.133 (PLACEHOLDER de referencia)
    stock: 40, // PLACEHOLDER
    image: "sensodyne-proteccion-completa-140.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/pasta-dental-sensodyne-proteccion-completa-x-140-g/p", shownPrice: "$12.133" },
  },
  {
    name: "Pasta dental Colgate Triple Acción x 180 g",
    description: "Pasta dental anticaries con flúor, sabor menta, para adultos. Tubo de 180 g.",
    category: "productos bucales",
    priceCents: 799_000, // $7.990 (PLACEHOLDER de referencia)
    stock: 60, // PLACEHOLDER
    image: "colgate-triple-accion-180.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/pasta-dental-colgate-triple-accion-x-180-g/p", shownPrice: "$7.990" },
  },
  {
    name: "Cepillo dental Oral-B Complete 40",
    description: "Cepillo dental manual de cerdas medias, para limpieza y cuidado de las encías. Para adultos.",
    category: "productos bucales",
    priceCents: 510_000, // $5.100 (PLACEHOLDER de referencia)
    stock: 70, // PLACEHOLDER
    image: "oral-b-complete-40.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/cepillo-dental-oral-b-complete-40/p", shownPrice: "$5.100" },
  },
  {
    name: "Cepillo dental Sensodyne Complete Care Soft",
    description: "Cepillo dental manual de cerdas suaves, pensado para dientes sensibles.",
    category: "productos bucales",
    priceCents: 532_000, // $5.320 (PLACEHOLDER de referencia)
    stock: 70, // PLACEHOLDER
    image: "sensodyne-complete-care-soft.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/cepillo-de-dientes-sensodyne-complete-care-soft/p", shownPrice: "$5.320", note: "precio de oferta (lista $7.094)" },
  },
  {
    name: "Hilo dental Farmacity encerado menta x 50 m",
    description: "Hilo dental encerado con sabor a menta que ayuda a remover la placa bacteriana entre los dientes y a mantener las encías sanas.",
    category: "productos bucales",
    priceCents: 254_000, // $2.540 (PLACEHOLDER de referencia)
    stock: 80, // PLACEHOLDER
    image: "farmacity-hilo-menta-50m.webp",
    source: { store: "Farmacity", url: "https://www.farmacity.com/hilo-dental-encerado-sabor-menta-x-50-m-160860/p", shownPrice: "$2.540" },
  },
];

// Productos genéricos de la primera versión del script (sin marca ni foto).
const PLACEHOLDER_NAMES = [
  "Barbijo quirúrgico tricapa (caja x 50)", "Barbijo N95", "Barbijo KN95 (pack x 10)",
  "Barbijo tricapa infantil (caja x 50)", "Barbijo de tela reutilizable",
  "Jarabe expectorante 120 ml", "Jarabe antitusivo 120 ml", "Jarabe para la tos infantil 100 ml",
  "Jarabe con miel y propóleo 150 ml", "Jarabe para la tos nocturno 120 ml",
  "Enjuague bucal menta 500 ml", "Enjuague bucal antiséptico 250 ml",
  "Pastillas para la garganta miel y limón (x 9)", "Spray bucal menta 15 ml",
  "Pasta dental con flúor 90 g", "Pasta dental blanqueadora 90 g", "Cepillo dental cerdas suaves",
  "Cepillo dental infantil", "Hilo dental encerado 50 m",
];

const url = process.env.DATABASE_URL_MIGRATIONS ?? process.env.DATABASE_URL;
if (!url) throw new Error("Falta DATABASE_URL_MIGRATIONS (o DATABASE_URL)");
const retirePlaceholders = process.argv.includes("--retire-placeholders");
const imagesDir = join(dirname(fileURLToPath(import.meta.url)), "catalog-images");

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("begin");
  let created = 0;
  let existing = 0;
  let imagesLinked = 0;
  for (const p of CATALOG) {
    const data = readFileSync(join(imagesDir, p.image));
    const found = await client.query<{ id: string; image_id: string | null }>(
      "select id, image_id from products where name = $1::varchar",
      [p.name],
    );
    let productId = found.rows[0]?.id;
    let needsImage = false;
    if (!productId) {
      // Sin constraint UNIQUE en products.name: se inserta solo si no existe otro con el mismo nombre.
      const ins = await client.query<{ id: string }>(
        `insert into products (name, description, category, price_cents, stock, image_id, active)
         values ($1::varchar, $2::varchar, $3::varchar, $4::int, $5::int, null, true) returning id`,
        [p.name, p.description, p.category, p.priceCents, p.stock],
      );
      productId = ins.rows[0]!.id;
      created++;
      needsImage = true;
    } else {
      existing++;
      needsImage = found.rows[0]!.image_id === null;
    }
    if (needsImage) {
      const img = await client.query<{ id: string }>(
        "insert into product_images (mime, data) values ('image/webp', $1) returning id",
        [data],
      );
      await client.query("update products set image_id = $1::uuid, updated_at = now() where id = $2::uuid", [img.rows[0]!.id, productId]);
      imagesLinked++;
    }
  }
  let retired = 0;
  if (retirePlaceholders) {
    const r = await client.query(
      "update products set active = false, updated_at = now() where name = any($1::text[]) and active",
      [PLACEHOLDER_NAMES],
    );
    retired = r.rowCount ?? 0;
  }
  await client.query("commit");
  console.log(`Catálogo: ${created} productos creados, ${existing} ya existían (sin cambios), ${imagesLinked} imágenes cargadas.`);
  if (retirePlaceholders) console.log(`Productos genéricos desactivados: ${retired}.`);
  const summary = await client.query(
    "select category, count(*)::int as n from products where active and category = any($1::text[]) group by category order by category",
    [["barbijos", "jarabes", "productos bucales"]],
  );
  for (const row of summary.rows) console.log(`  ${row.category}: ${row.n} activos`);
} catch (e) {
  await client.query("rollback").catch(() => {});
  throw e;
} finally {
  await client.end();
}
