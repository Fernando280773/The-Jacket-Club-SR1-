import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { handleStripeWebhook } from "./webhook";

const stripe = new Stripe("sk_test_dummy");
const SECRET = "whsec_test_secret";
const constructEvent = (b: string, s: string, k: string) => stripe.webhooks.constructEvent(b, s, k);
const body = JSON.stringify({
  id: "evt_1",
  object: "event",
  type: "checkout.session.completed",
  data: { object: { id: "cs_test_1", object: "checkout.session", payment_status: "paid", metadata: { basket_id: "b1" } } },
});
const sign = (payload: string, secret = SECRET) => stripe.webhooks.generateTestHeaderString({ payload, secret });

describe("Stripe webhook", () => {
  it("refuses a message without a valid Stripe signature", async () => {
    const fulfil = vi.fn();
    expect((await handleStripeWebhook(body, null, { secret: SECRET, constructEvent, fulfil })).status).toBe(400);
    expect((await handleStripeWebhook(body, sign(body, "whsec_wrong"), { secret: SECRET, constructEvent, fulfil })).status).toBe(400);
    expect(fulfil).not.toHaveBeenCalled();
  });

  it("creates the order from a signed checkout.session.completed", async () => {
    const fulfil = vi.fn().mockResolvedValue({ ok: true, orderId: "o1", orderNumber: 1001, created: true });
    const r = await handleStripeWebhook(body, sign(body), { secret: SECRET, constructEvent, fulfil });
    expect(r).toEqual({ status: 200, message: "Order 1001" });
    expect(fulfil).toHaveBeenCalledWith(expect.objectContaining({ id: "cs_test_1" }));
  });

  it("the same message twice still answers OK (the database returns the first order)", async () => {
    const fulfil = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, orderId: "o1", orderNumber: 1001, created: true })
      .mockResolvedValueOnce({ ok: true, orderId: "o1", orderNumber: 1001, created: false });
    const deps = { secret: SECRET, constructEvent, fulfil };
    expect((await handleStripeWebhook(body, sign(body), deps)).message).toBe("Order 1001");
    expect((await handleStripeWebhook(body, sign(body), deps)).message).toBe("Order 1001");
  });

  it("asks Stripe to retry if saving fails, and ignores other events", async () => {
    const failing = vi.fn().mockResolvedValue({ ok: false, reason: "error", message: "db down" });
    expect((await handleStripeWebhook(body, sign(body), { secret: SECRET, constructEvent, fulfil: failing })).status).toBe(500);
    const other = JSON.stringify({ id: "evt_2", object: "event", type: "charge.refunded", data: { object: {} } });
    const fulfil = vi.fn();
    expect(await handleStripeWebhook(other, sign(other), { secret: SECRET, constructEvent, fulfil })).toEqual({ status: 200, message: "Ignored" });
    expect(fulfil).not.toHaveBeenCalled();
  });

  it("syncs charge.refunded and retries on failure, and reports charge.dispute.created", async () => {
    const refundBody = JSON.stringify({ id: "evt_3", object: "event", type: "charge.refunded", data: { object: { id: "ch_1", payment_intent: "pi_1" } } });
    const onChargeRefunded = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, message: "Synced 1 refund(s)" })
      .mockResolvedValueOnce({ ok: false, message: "db error" });
    const fulfil = vi.fn();
    expect(await handleStripeWebhook(refundBody, sign(refundBody), { secret: SECRET, constructEvent, fulfil, onChargeRefunded })).toEqual({
      status: 200,
      message: "Synced 1 refund(s)",
    });
    expect(await handleStripeWebhook(refundBody, sign(refundBody), { secret: SECRET, constructEvent, fulfil, onChargeRefunded })).toEqual({
      status: 500,
      message: "db error",
    });

    const disputeBody = JSON.stringify({ id: "evt_4", object: "event", type: "charge.dispute.created", data: { object: { id: "dp_1", amount: 850 } } });
    const onDisputeCreated = vi.fn().mockResolvedValue(undefined);
    expect(await handleStripeWebhook(disputeBody, sign(disputeBody), { secret: SECRET, constructEvent, fulfil, onDisputeCreated })).toEqual({
      status: 200,
      message: "Dispute recorded",
    });
    expect(onDisputeCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "dp_1" }));
  });

  it("releases expired checkout sessions when onSessionExpired is provided", async () => {
    const expired = JSON.stringify({
      id: "evt_exp",
      object: "event",
      type: "checkout.session.expired",
      data: { object: { id: "cs_exp_1", object: "checkout.session", metadata: { basket_id: "b1", deposit_coupon_id: "cpn_1" } } },
    });
    const fulfil = vi.fn();
    const onSessionExpired = vi.fn().mockResolvedValue(undefined);
    expect(await handleStripeWebhook(expired, sign(expired), { secret: SECRET, constructEvent, fulfil, onSessionExpired })).toEqual({
      status: 200,
      message: "Expired session released",
    });
    expect(onSessionExpired).toHaveBeenCalledWith(expect.objectContaining({ id: "cs_exp_1" }));
    expect(fulfil).not.toHaveBeenCalled();
  });
});
