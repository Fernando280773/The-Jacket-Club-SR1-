import "server-only";
import { buildReceipt } from "../receipt";
import { adminClient } from "./admin";
import { emailConfigured, sendEmail } from "./email";
import { orderById } from "./orders";

export type SendResult = "sent" | "already_sent" | "no_email" | "not_configured" | "failed";

/**
 * Sends the receipt at most once per order. The order row is claimed first (receipt_sent_at),
 * so the thank-you page and the Stripe webhook can both call this safely.
 */
export async function sendReceiptOnce(orderId: string, siteUrl: string): Promise<SendResult> {
  if (!emailConfigured()) return "not_configured";
  const order = await orderById(orderId);
  if (!order) return "failed";
  const email = order.customers?.email;
  if (!email) return "no_email";

  const db = adminClient();
  const { data: claimed } = await db
    .from("orders")
    .update({ receipt_sent_at: new Date().toISOString() })
    .eq("id", orderId)
    .is("receipt_sent_at", null)
    .select("id");
  if (!claimed || claimed.length === 0) return "already_sent";

  const { subject, html, text } = buildReceipt(order, `${siteUrl}/order/${order.access_token}`);
  const ok = await sendEmail({ to: email, subject, html, text, idempotencyKey: `receipt-${orderId}` });
  if (!ok) {
    await db.from("orders").update({ receipt_sent_at: null }).eq("id", orderId); // let a later call retry
    return "failed";
  }
  return "sent";
}

/**
 * Staff "Resend receipt": sends the receipt again to the email the customer gave.
 * At most one resend per order per 10 minutes (Resend drops repeats with the same idempotency key).
 */
export async function resendReceipt(orderId: string, siteUrl: string): Promise<Exclude<SendResult, "already_sent">> {
  if (!emailConfigured()) return "not_configured";
  const order = await orderById(orderId);
  if (!order) return "failed";
  const email = order.customers?.email;
  if (!email) return "no_email";
  const { subject, html, text } = buildReceipt(order, `${siteUrl}/order/${order.access_token}`);
  const window10 = Math.floor(Date.now() / 600_000);
  const ok = await sendEmail({
    to: email,
    subject: `Copy: ${subject}`,
    html,
    text,
    idempotencyKey: `receipt-resend-${orderId}-${window10}`,
  });
  return ok ? "sent" : "failed";
}
