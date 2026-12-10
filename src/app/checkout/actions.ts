"use server";

import { headers } from "next/headers";
import { randomBytes } from "node:crypto";
import { checkDetails, normaliseUkMobile, stripeLineItems } from "@/lib/checkout";
import { getMenu } from "@/lib/menu";
import { getOpenStatus } from "@/lib/opening";
import { parseLines, priceBasket, pricingMenuFrom } from "@/lib/pricing";
import { pickupSlots } from "@/lib/slots";
import { adminClient } from "@/lib/server/admin";
import { orderingOpen } from "@/lib/server/ordering";
import { staffTestActive } from "@/lib/server/staff-test";
import { paymentsConfigured, stripe } from "@/lib/server/stripe";
import { deliverySlots, milesText } from "@/lib/delivery";
import { claimDepositForTable, depositForTable, recordDepositCoupon, releaseDepositForBasket } from "@/lib/server/bookings";
import { quoteForAddress } from "@/lib/server/delivery";
import { formatPence } from "@/lib/money";
import { allowServerAction } from "@/lib/server/rate-limit";
import { siteOriginFromHeaders } from "@/lib/server/site-origin";
import { tableForToken } from "@/lib/server/tables";

export type StartCheckoutInput = {
  lines: unknown;
  orderType: string;
  tableToken?: string;
  pickupAt?: string;
  deliveryAddress?: string;
  deliveryNote?: string;
  name: string;
  phone: string;
  email: string;
  /** The signed-in customer's login token, so the order joins their account. */
  accessToken?: string;
  /** Delivery only: save this address to the customer's account. */
  saveAddress?: boolean;
};

export type StartCheckoutResult = { ok: true; url: string } | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Re-prices the basket on the server, saves it, and opens a Stripe payment page.
 * Nothing becomes an order until Stripe confirms payment (see fulfilSession).
 */
export async function startCheckout(input: StartCheckoutInput): Promise<StartCheckoutResult> {
  // Everyone ordering at a table on the shop wifi shares one address, so this limit is set well
  // above a full dining room. It only stops a script hammering checkout.
  if (!(await allowServerAction("checkout", { limit: 60, windowMs: 10 * 60_000 }))) {
    return { ok: false, error: "Too many checkout attempts. Please wait a few minutes and try again." };
  }
  const now = new Date();
  const staffTest = await staffTestActive();
  if (!orderingOpen(now, true, staffTest)) return { ok: false, error: "Ordering opens on 10 December." };
  const details = { name: String(input.name ?? ""), phone: String(input.phone ?? ""), email: String(input.email ?? "") };
  const fieldErrors = checkDetails(details);
  if (Object.keys(fieldErrors).length > 0) return { ok: false, error: "Please check your details.", fieldErrors };
  const phone = normaliseUkMobile(details.phone)!;

  const result = await getMenu({ fresh: true });
  if (!result.ok) return { ok: false, error: "The menu could not be loaded. Please try again." };
  const menu = result.menu;
  const basket = priceBasket(pricingMenuFrom(menu), parseLines(input.lines));
  if (basket.lines.length === 0) return { ok: false, error: "Your basket is empty." };
  if (!basket.isValid) return { ok: false, error: "Something in your basket has changed. Please check your basket." };
  if (!paymentsConfigured()) return { ok: false, error: "Payments are not set up on this site yet." };

  const db = adminClient();
  const { data: shop } = await db.from("shops").select("id, shop_settings(is_accepting_orders)").eq("slug", "the-jacket-club-sr1").single();
  if (!shop) return { ok: false, error: "Shop not found." };
  const settings = (Array.isArray(shop.shop_settings) ? shop.shop_settings[0] : shop.shop_settings) as { is_accepting_orders: boolean } | null;
  if (!orderingOpen(now, settings?.is_accepting_orders ?? true, staffTest)) return { ok: false, error: "We're not taking online orders right now. Please try again later." };

  let pickupAt: string | null = null;
  let tableId: string | null = null;
  let tableNumber = "";
  let deposit: { bookingId: string; creditPence: number } | null = null;
  let delivery: { label: string; postcode: string; latitude: number; longitude: number; miles: number; feePence: number; note: string } | null = null;
  if (input.orderType === "collect") {
    const slot = pickupSlots(menu.hours, now).find((s) => s.iso === input.pickupAt);
    if (!slot) return { ok: false, error: "Please choose a collection time.", fieldErrors: { pickupAt: "Please choose a collection time" } };
    pickupAt = slot.iso;
  } else if (input.orderType === "table") {
    const table = input.tableToken ? await tableForToken(input.tableToken) : null;
    if (!table) return { ok: false, error: "Please scan the QR code on your table to order to it." };
    if (!getOpenStatus(menu.hours, now).isOpen) return { ok: false, error: "We're closed right now, so we can't take table orders." };
    tableId = table.id;
    tableNumber = String(table.number);
  } else if (input.orderType === "delivery") {
    if (basket.subtotalPence < menu.deliveryMinPence) return { ok: false, error: `Delivery needs at least ${formatPence(menu.deliveryMinPence)} of food.` };
    const slot = deliverySlots(menu.hours, now).find((s) => s.iso === input.pickupAt);
    if (!slot) return { ok: false, error: "Please choose a delivery time.", fieldErrors: { pickupAt: "Please choose a delivery time" } };
    const quote = await quoteForAddress(String(input.deliveryAddress ?? "").slice(0, 200));
    if (!quote.ok) return { ok: false, error: quote.error };
    pickupAt = slot.iso;
    delivery = {
      label: quote.address.label,
      postcode: quote.address.postcode,
      latitude: quote.address.latitude,
      longitude: quote.address.longitude,
      miles: quote.miles,
      feePence: quote.feePence,
      note: String(input.deliveryNote ?? "").trim().slice(0, 200),
    };
  } else {
    return { ok: false, error: "To book a table, use Book a table. To order now, choose Collect, Table or Delivery." };
  }

  // Save the basket atomically on the server (and lazily prune >24h abandoned baskets).
  const lines = parseLines(input.lines);
  const rpcLines = lines.map((line) => ({
    itemCode: line.itemCode,
    quantity: line.quantity,
    options: Object.values(line.choices).flatMap((picked) => Object.entries(picked).map(([optionId, count]) => ({ optionId, count }))),
  }));
  const { data: savedBasketId, error: basketError } = await db.rpc("create_checkout_basket", {
    p_shop_id: shop.id,
    p_device_token: randomBytes(16).toString("hex"),
    p_order_type: input.orderType,
    p_dining_table_id: tableId,
    p_delivery: delivery,
    p_lines: rpcLines,
  });
  if (basketError || typeof savedBasketId !== "string") return { ok: false, error: "Could not save your basket. Please try again." };

  if (tableId) {
    deposit = await claimDepositForTable(tableId, savedBasketId, basket.subtotalPence).catch(() => null);
  }

  // A signed-in customer: checked with Supabase, never trusted from the browser.
  let accountUserId = "";
  if (input.accessToken) {
    const { data: who } = await db.auth.getUser(String(input.accessToken)).catch(() => ({ data: { user: null } }));
    if (who.user?.email_confirmed_at) accountUserId = who.user.id;
  }

  const h = await headers();
  const origin = siteOriginFromHeaders(h);
  let couponId: string | null = null;
  try {
    // A table booking's deposit comes off once, as a one-off Stripe discount.
    const coupon = deposit
      ? await stripe().coupons.create({ amount_off: deposit.creditPence, currency: "gbp", duration: "once", max_redemptions: 1, name: "Booking deposit" })
      : null;
    couponId = coupon?.id ?? null;
    if (deposit && couponId) await recordDepositCoupon(deposit.bookingId, savedBasketId, couponId).catch(() => {});

    const metadata = {
      basket_id: savedBasketId,
      order_type: input.orderType,
      pickup_at: pickupAt ?? "",
      table_number: tableNumber,
      name: details.name.trim(),
      phone,
      email: details.email.trim(),
      deposit_booking_id: deposit?.bookingId ?? "",
      deposit_credit_pence: deposit ? String(deposit.creditPence) : "",
      deposit_coupon_id: couponId ?? "",
      staff_test: staffTest ? "1" : "",
      account_user_id: accountUserId,
      save_address: accountUserId && delivery && input.saveAddress ? "1" : "",
    };

    const session = await stripe().checkout.sessions.create({
      ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
      mode: "payment",
      line_items: [
        ...stripeLineItems(basket),
        ...(delivery
          ? [{ quantity: 1, price_data: { currency: "gbp", unit_amount: delivery.feePence, product_data: { name: `Delivery (${milesText(delivery.miles)} miles)`, description: delivery.label.slice(0, 200) } } }]
          : []),
      ],
      customer_email: metadata.email || undefined,
      client_reference_id: savedBasketId,
      metadata,
      payment_intent_data: { metadata: { basket_id: savedBasketId }, description: staffTest ? "The Jacket Club SR1 order (STAFF TEST)" : "The Jacket Club SR1 order" },
      success_url: `${origin}/order/confirmed?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/checkout?cancelled=1`,
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
    });
    if (!session.url) throw new Error("no url");
    return { ok: true, url: session.url };
  } catch {
    if (deposit || couponId) await releaseDepositForBasket(savedBasketId, couponId).catch(() => {});
    return { ok: false, error: "Could not open the payment page. Please try again." };
  }
}

/** The booking deposit that would come off a table order now, so checkout can show it before paying. */
export async function tableDepositPreview(tableToken: string, lines: unknown): Promise<number> {
  try {
    const table = await tableForToken(String(tableToken));
    if (!table) return 0;
    const result = await getMenu({ fresh: true });
    if (!result.ok) return 0;
    const basket = priceBasket(pricingMenuFrom(result.menu), parseLines(lines));
    return (await depositForTable(table.id, basket.subtotalPence))?.creditPence ?? 0;
  } catch {
    return 0;
  }
}
