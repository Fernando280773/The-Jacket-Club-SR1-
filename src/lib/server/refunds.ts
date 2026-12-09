import "server-only";
import * as Sentry from "@sentry/nextjs";
import type Stripe from "stripe";
import { formatPence } from "../money";
import { buildRefundEmail } from "../refund-email";
import { adminClient } from "./admin";
import { emailConfigured, sendEmail } from "./email";
import { orderById } from "./orders";
import { stripe } from "./stripe";

export type RefundOrderResult =
  | { ok: true; refundedPence: number; totalRefundedPence: number; isFullRefund: boolean; emailSent: boolean }
  | { ok: false; status: number; error: string };

type RecordRefundRow = {
  order_id: string;
  newly_recorded: boolean;
  is_full_refund: boolean;
  total_refunded_pence: number;
};

async function sendRefundConfirmation(orderId: string, stripeRefundId: string, amountPence: number, isFullRefund: boolean, reason?: string | null): Promise<boolean> {
  if (!emailConfigured()) return false;
  const order = await orderById(orderId);
  const email = order?.customers?.email;
  if (!order || !email) return false;
  const { subject, html, text } = buildRefundEmail({
    orderNumber: order.number,
    customerName: order.customer_name,
    amountPence,
    isFullRefund,
    reason,
  });
  return sendEmail({ to: email, subject, html, text, idempotencyKey: `refund-${stripeRefundId}` });
}

/**
 * Owner-only Stripe refund for a food order (full or partial).
 * Calls Stripe with an idempotency key, records the refund in Postgres, updates payment/order status,
 * and emails the customer if an email address is on file.
 */
export async function refundOrderByOwner(input: {
  shopId: string;
  orderId: string;
  amountPence: number;
  reason?: string;
  staffName: string;
}): Promise<RefundOrderResult> {
  const db = adminClient();
  const { data: order } = await db
    .from("orders")
    .select("id, shop_id, number, is_staff_test")
    .eq("id", input.orderId)
    .maybeSingle();

  if (!order || order.shop_id !== input.shopId) return { ok: false, status: 404, error: "Order not found." };
  if (order.is_staff_test) return { ok: false, status: 400, error: "Staff test orders cannot be refunded here." };

  const { data: payment } = await db
    .from("payments")
    .select("id, stripe_payment_intent_id, amount_pence")
    .eq("order_id", order.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!payment?.stripe_payment_intent_id) return { ok: false, status: 400, error: "No Stripe payment found for this order." };

  const { data: priorRefunds } = await db.from("refunds").select("amount_pence").eq("payment_id", payment.id);
  const alreadyRefunded = (priorRefunds ?? []).reduce((sum, r) => sum + r.amount_pence, 0);
  const remaining = payment.amount_pence - alreadyRefunded;

  if (remaining <= 0) return { ok: false, status: 400, error: "This order has already been fully refunded." };
  if (!Number.isInteger(input.amountPence) || input.amountPence < 1 || input.amountPence > remaining) {
    return { ok: false, status: 400, error: `Refund amount must be between £0.01 and ${formatPence(remaining)}.` };
  }

  const cleanReason = (input.reason ?? "").trim().slice(0, 300);
  const note = cleanReason ? `${cleanReason} (by ${input.staffName})` : `Refunded by ${input.staffName}`;
  const idempotencyKey = `order-refund-${order.id}-${alreadyRefunded}-${input.amountPence}`;

  try {
    const refund = await stripe().refunds.create(
      {
        payment_intent: payment.stripe_payment_intent_id,
        amount: input.amountPence,
        metadata: { order_id: order.id, order_number: String(order.number), staff: input.staffName, ...(cleanReason ? { reason: cleanReason } : {}) },
      },
      { idempotencyKey },
    );

    const { data, error } = await db.rpc("record_order_refund", {
      p_payment_intent: payment.stripe_payment_intent_id,
      p_stripe_refund_id: refund.id,
      p_amount_pence: input.amountPence,
      p_reason: note,
    });
    if (error) {
      console.error(`Order #${order.number}: Stripe refund ${refund.id} succeeded but DB record failed`, error);
      Sentry.captureException(error, { tags: { area: "order-refund" }, extra: { orderId: order.id, refundId: refund.id } });
      return { ok: false, status: 500, error: "Stripe refunded the card, but saving the record failed. Check Stripe Dashboard." };
    }

    const row = (Array.isArray(data) ? data[0] : data) as RecordRefundRow | undefined;
    const isFull = row?.is_full_refund ?? alreadyRefunded + input.amountPence >= payment.amount_pence;
    const totalRefunded = row?.total_refunded_pence ?? alreadyRefunded + input.amountPence;
    const emailSent = await sendRefundConfirmation(order.id, refund.id, input.amountPence, isFull, cleanReason || null).catch(() => false);

    return { ok: true, refundedPence: input.amountPence, totalRefundedPence: totalRefunded, isFullRefund: isFull, emailSent };
  } catch (err) {
    console.error(`Order #${order.number}: Stripe refund failed`, err);
    Sentry.captureException(err, { tags: { area: "order-refund" }, extra: { orderId: order.id, amountPence: input.amountPence } });
    return { ok: false, status: 502, error: "Stripe couldn't process that refund right now. Please try again or check Stripe Dashboard." };
  }
}

/**
 * Syncs a Stripe `charge.refunded` webhook event into Postgres idempotently.
 * Handles refunds initiated directly in Stripe Dashboard without duplicating Admin-initiated ones.
 */
export async function syncChargeRefunded(charge: Stripe.Charge): Promise<{ ok: boolean; message: string }> {
  const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (!pi) return { ok: true, message: "No payment intent" };

  try {
    let refundItems = charge.refunds?.data ?? [];
    if (refundItems.length === 0) {
      const listed = await stripe().refunds.list({ payment_intent: pi, limit: 20 });
      refundItems = listed.data;
    }

    const db = adminClient();
    let synced = 0;
    for (const r of refundItems) {
      if (r.status === "failed" || r.status === "canceled") continue;
      if (!r.id || !r.amount || r.amount <= 0) continue;
      const reason = r.metadata?.reason || (r.reason ? `Stripe refund (${r.reason})` : "Refunded via Stripe");
      const { data, error } = await db.rpc("record_order_refund", {
        p_payment_intent: pi,
        p_stripe_refund_id: r.id,
        p_amount_pence: r.amount,
        p_reason: reason,
      });
      if (error) {
        console.error("charge.refunded: record_order_refund failed", pi, r.id, error.message);
        return { ok: false, message: error.message };
      }
      const row = (Array.isArray(data) ? data[0] : data) as RecordRefundRow | undefined;
      if (row) {
        synced++;
        if (row.newly_recorded) {
          await sendRefundConfirmation(row.order_id, r.id, r.amount, row.is_full_refund, r.metadata?.reason ?? null).catch(() => {});
        }
      }
    }
    return { ok: true, message: synced > 0 ? `Synced ${synced} refund(s)` : "No matching order payment" };
  } catch (err) {
    console.error("charge.refunded sync failed", pi, err);
    Sentry.captureException(err, { tags: { area: "order-refund-webhook" }, extra: { paymentIntent: pi, chargeId: charge.id } });
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Alerts the owner via Sentry and server logs when a customer opens a Stripe dispute/chargeback. */
export async function reportDispute(dispute: Stripe.Dispute): Promise<void> {
  const pi = typeof dispute.payment_intent === "string" ? dispute.payment_intent : dispute.payment_intent?.id ?? null;
  const msg = `Stripe dispute ${dispute.id} (${formatPence(dispute.amount)}, reason: ${dispute.reason ?? "unknown"})`;
  console.error(msg, { paymentIntent: pi, status: dispute.status });
  Sentry.captureMessage(msg, {
    level: "error",
    tags: { area: "stripe-dispute" },
    extra: { disputeId: dispute.id, paymentIntent: pi, amountPence: dispute.amount, reason: dispute.reason, status: dispute.status },
  });
}
