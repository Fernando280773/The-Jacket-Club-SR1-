import { refundOrderByOwner } from "@/lib/server/refunds";
import { staffFromRequest } from "@/lib/server/staff-auth";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Owner only: issue a full or partial Stripe refund for a paid food order. */
export async function POST(req: Request) {
  const owner = await staffFromRequest(req, ["owner"]);
  if (!owner) return Response.json({ ok: false, error: "Only the owner can issue refunds." }, { status: 401 });

  let body: { orderId?: unknown; amountPence?: unknown; reason?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "Bad request." }, { status: 400 });
  }

  const orderId = typeof body.orderId === "string" && UUID.test(body.orderId) ? body.orderId : null;
  const amountPence = typeof body.amountPence === "number" && Number.isInteger(body.amountPence) ? body.amountPence : null;
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 300) : "";

  if (!orderId || amountPence === null || amountPence <= 0) {
    return Response.json({ ok: false, error: "Enter a valid order and refund amount." }, { status: 400 });
  }

  const result = await refundOrderByOwner({
    shopId: owner.shopId,
    orderId,
    amountPence,
    reason,
    staffName: owner.name,
  });

  if (!result.ok) return Response.json({ ok: false, error: result.error }, { status: result.status });
  return Response.json(result);
}
