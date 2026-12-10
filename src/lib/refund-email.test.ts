import { describe, expect, it } from "vitest";
import { buildRefundEmail } from "./refund-email";

describe("buildRefundEmail", () => {
  it("builds a full refund email with the customer's first name and order number", () => {
    const email = buildRefundEmail({
      orderNumber: 1042,
      customerName: "Jane Doe",
      amountPence: 1250,
      isFullRefund: true,
      reason: "Shop closed early",
    });
    expect(email.subject).toBe("Full refund of £12.50 for order #1042 · The Jacket Club SR1");
    expect(email.text).toContain("Hi Jane,");
    expect(email.text).toContain("full refund of £12.50");
    expect(email.text).toContain("Note: Shop closed early");
    expect(email.html).toContain("Full refund: £12.50");
  });

  it("builds a partial refund email and escapes HTML in reason and name", () => {
    const email = buildRefundEmail({
      orderNumber: 1043,
      customerName: null,
      amountPence: 350,
      isFullRefund: false,
      reason: '<script>alert("x")</script>',
    });
    expect(email.subject).toBe("Partial refund of £3.50 for order #1043 · The Jacket Club SR1");
    expect(email.text).toContain("Hi,");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });
});
