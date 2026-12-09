import { formatPence } from "./money";

export type RefundEmailInput = {
  orderNumber: number;
  customerName: string | null;
  amountPence: number;
  isFullRefund: boolean;
  reason?: string | null;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Builds a concise customer refund confirmation email (HTML + plain text). */
export function buildRefundEmail(input: RefundEmailInput): { subject: string; html: string; text: string } {
  const amount = formatPence(input.amountPence);
  const kind = input.isFullRefund ? "Full refund" : "Partial refund";
  const first = input.customerName?.trim().split(/\s+/)[0] || "";
  const greeting = first ? `Hi ${first},` : "Hi,";
  const cleanReason = input.reason?.trim() || "";
  const subject = `${kind} of ${amount} for order #${input.orderNumber} · The Jacket Club SR1`;

  const lines = [
    greeting,
    "",
    `We have issued a ${kind.toLowerCase()} of ${amount} for your order #${input.orderNumber} at The Jacket Club SR1.`,
    ...(cleanReason ? [`Note: ${cleanReason}`] : []),
    "",
    "The refund goes back to the card you paid with and usually appears within 5–10 working days depending on your bank.",
    "",
    "If you have any questions, reply to this email.",
    "The Jacket Club SR1 · 12–14 Park Lane, Sunderland SR1 3NX",
  ];

  const html = `<!doctype html><html lang="en-GB"><body style="margin:0;padding:24px;background:#FBF7EE;font-family:system-ui,-apple-system,sans-serif;color:#17241A;line-height:1.5">
  <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border-radius:16px;padding:24px;border:1px solid #E2DDD0">
    <p style="margin:0 0 8px;font-size:13px;font-weight:700;color:#1F4A2C;letter-spacing:0.04em;text-transform:uppercase">The Jacket Club SR1</p>
    <h1 style="margin:0 0 16px;font-size:22px;color:#1F4A2C">${esc(kind)}: ${esc(amount)}</h1>
    <p style="margin:0 0 12px">${esc(greeting)}</p>
    <p style="margin:0 0 12px">We have issued a ${esc(kind.toLowerCase())} of <strong>${esc(amount)}</strong> for your order <strong>#${input.orderNumber}</strong>.</p>
    ${cleanReason ? `<p style="margin:0 0 12px;padding:10px 12px;background:#FBF7EE;border-radius:10px"><strong>Note:</strong> ${esc(cleanReason)}</p>` : ""}
    <p style="margin:0 0 16px;font-size:14px;color:#526156">The money goes back to the card you paid with and usually appears within 5–10 working days depending on your bank.</p>
    <p style="margin:0;font-size:13px;color:#526156">Questions? Just reply to this email.<br/>12–14 Park Lane, Sunderland SR1 3NX</p>
  </div>
</body></html>`;

  return { subject, html, text: lines.join("\n") };
}
