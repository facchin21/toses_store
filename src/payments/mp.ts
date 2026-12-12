import { MercadoPagoConfig, Order } from "mercadopago";
import { config } from "../config.js";
import { centsToAmount } from "../lib/money.js";

const client = new MercadoPagoConfig({
  accessToken: config.MP_ACCESS_TOKEN, // solo backend; nunca llega al frontend
  options: { timeout: 8_000 },
});
const orderApi = new Order(client);

/** IDs de orders de MP: "ORD..." / "ORDTST..." alfanuméricos. */
export const MP_ORDER_ID_RE = /^ORD[A-Z0-9]{10,60}$/;

const CHECKOUT_HOSTS = /^(www\.)?mercadopago\.com(\.ar)?$|^sandbox\.mercadopago\.com(\.ar)?$/;

export async function createMpOrder(params: { orderId: string; totalCents: number }) {
  const base = config.APP_BASE_URL;
  const created = await orderApi.create({
    body: {
      type: "online",
      processing_mode: "manual",
      total_amount: centsToAmount(params.totalCents), // monto calculado en el servidor
      external_reference: params.orderId,
      description: `Pedido ${params.orderId.slice(0, 8)}`,
      expiration_time: "PT30M",
      config: {
        online: {
          success_url: `${base}/checkout-return.html?order=${params.orderId}`,
          failure_url: `${base}/checkout-return.html?order=${params.orderId}`,
          pending_url: `${base}/checkout-return.html?order=${params.orderId}`,
          auto_return: "all",
        },
      },
    },
    requestOptions: { idempotencyKey: `toses-order-${params.orderId}` },
  });
  const url = created.checkout_url;
  if (!created.id || !url) throw new Error("respuesta de MP sin id/checkout_url");
  const parsed = new URL(url);
  // Allowlist del destino: el navegador solo navega a Mercado Pago por https.
  if (parsed.protocol !== "https:" || !CHECKOUT_HOSTS.test(parsed.hostname)) {
    throw new Error("checkout_url con host inesperado");
  }
  return { mpOrderId: created.id, checkoutUrl: parsed.toString() };
}

export async function getMpOrder(mpOrderId: string) {
  return orderApi.get({ id: mpOrderId });
}
