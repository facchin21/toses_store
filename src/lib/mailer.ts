import { config } from "../config.js";
import { log } from "./log.js";

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

/**
 * Envía un email transaccional vía la API de Resend (sin SDK: menos dependencias).
 * Diseño fail-open para el flujo de negocio: si no hay proveedor configurado o el
 * envío falla, NO se lanza (el registro/checkout no deben romperse por el mailer);
 * se registra para diagnóstico. No se loguea el contenido ni la API key.
 */
export async function sendEmail(mail: Mail): Promise<boolean> {
  if (!config.RESEND_API_KEY) {
    log("warn", "mail.skipped_no_provider", { subject: mail.subject });
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: config.EMAIL_FROM,
        to: [mail.to],
        subject: mail.subject,
        html: mail.html,
        ...(mail.text ? { text: mail.text } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      log("error", "mail.send_failed", { status: res.status, body: body.slice(0, 300) });
      return false;
    }
    log("info", "mail.sent", { subject: mail.subject });
    return true;
  } catch (err) {
    log("error", "mail.send_error", { err: String(err) });
    return false;
  }
}

/** Escapa texto que va dentro del HTML del email (defensa contra inyección en el template). */
function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function verificationEmail(name: string, url: string): Pick<Mail, "subject" | "html" | "text"> {
  const safeName = esc(name);
  const safeUrl = esc(url);
  return {
    subject: "Verificá tu email — Toses Store",
    text: `Hola ${name}, confirmá tu email para comprar en Toses Store: ${url}`,
    html: `<!doctype html><html lang="es"><body style="font-family:system-ui,Segoe UI,Arial,sans-serif;background:#f6f6f7;margin:0;padding:24px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;border:1px solid #e5e7eb">
    <h1 style="font-size:20px;margin:0 0 16px">Confirmá tu email</h1>
    <p style="color:#374151;line-height:1.5">Hola ${safeName}, gracias por registrarte en <strong>Toses Store</strong>. Para poder realizar compras, confirmá que este email es tuyo:</p>
    <p style="text-align:center;margin:28px 0">
      <a href="${safeUrl}" style="background:#111827;color:#fff;text-decoration:none;padding:12px 24px;border-radius:8px;display:inline-block">Verificar mi email</a>
    </p>
    <p style="color:#6b7280;font-size:13px;line-height:1.5">Si el botón no funciona, copiá y pegá este enlace en tu navegador:<br><span style="word-break:break-all">${safeUrl}</span></p>
    <p style="color:#9ca3af;font-size:12px;margin-top:24px">Si no te registraste en Toses Store, ignorá este mensaje.</p>
  </div>
</body></html>`,
  };
}
