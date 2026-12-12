import { describe, expect, it } from "vitest";
import { amountToCents, centsToAmount } from "../src/lib/money.js";
import { escapeLike } from "../src/lib/schemas.js";
import { sniffImage } from "../src/admin/images.js";
import { checkMpOrder } from "../src/payments/verify.js";
import { timestampFresh } from "../src/payments/webhook.js";

describe("dinero en centavos", () => {
  it("convierte sin floats", () => {
    expect(centsToAmount(0)).toBe("0.00");
    expect(centsToAmount(5)).toBe("0.05");
    expect(centsToAmount(123456)).toBe("1234.56");
    expect(amountToCents("1234.5")).toBe(123450);
    expect(amountToCents("1234")).toBe(123400);
    expect(amountToCents("1e3")).toBeNull();
    expect(amountToCents("-1.00")).toBeNull();
    expect(amountToCents(10)).toBeNull();
  });
});

describe("escapeLike", () => {
  it("escapa comodines", () => expect(escapeLike("50%_a\\b")).toBe("50\\%\\_a\\\\b"));
});

describe("magic bytes", () => {
  it("detecta solo jpeg/png/webp", () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniffImage(Buffer.from("<svg></svg>"))).toBeNull();
    expect(sniffImage(Buffer.from("GIF89a"))).toBeNull();
  });
});

describe("verificación de la order de MP", () => {
  const ours = { id: "11111111-1111-4111-8111-111111111111", totalCents: 150000, mpOrderId: "ORDTST0001", currency: "ARS" };
  const ok = { id: "ORDTST0001", external_reference: ours.id, status: "processed", status_detail: "accredited", total_amount: "1500.00", total_paid_amount: "1500.00", currency: "ARS" };
  it("acepta solo coincidencia total", () => {
    expect(checkMpOrder(ok, ours)).toBe("ok");
    expect(checkMpOrder({ ...ok, status_detail: "waiting_payment" }, ours)).toBe("not_approved");
    expect(checkMpOrder({ ...ok, total_paid_amount: "1499.99" }, ours)).toBe("mismatch");
    expect(checkMpOrder({ ...ok, currency: "BRL" }, ours)).toBe("mismatch");
    expect(checkMpOrder({ ...ok, id: "ORDTST0002" }, ours)).toBe("mismatch");
    expect(checkMpOrder({ ...ok, external_reference: "otra" }, ours)).toBe("mismatch");
  });
});

describe("anti replay del webhook", () => {
  const now = 1_800_000_000_000;
  it("acepta ts reciente en ms o s, rechaza viejo o ausente", () => {
    expect(timestampFresh(`ts=${now - 60_000},v1=x`, now)).toBe(true);
    expect(timestampFresh(`ts=${Math.floor(now / 1000) - 60},v1=x`, now)).toBe(true);
    expect(timestampFresh(`ts=${now - 3_600_000},v1=x`, now)).toBe(false);
    expect(timestampFresh("v1=x", now)).toBe(false);
    expect(timestampFresh(undefined, now)).toBe(false);
  });
});
