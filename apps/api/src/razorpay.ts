import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const providerId = (prefix: string) =>
  z
    .string()
    .regex(new RegExp("^" + prefix + "_[A-Za-z0-9]+$"))
    .max(64);
const amount = z.number().int().positive().max(1_000_000_000);
const linkSchema = z.object({
  id: providerId("plink"),
  reference_id: z.string().uuid(),
  amount,
  currency: z.literal("INR"),
  amount_paid: z.number().int().nonnegative(),
  status: z.enum(["created", "paid", "cancelled", "expired", "partially_paid"]),
  short_url: z.url().refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "rzp.io" &&
      !url.username &&
      !url.password &&
      !url.port
    );
  }),
  payments: z
    .array(z.object({ payment_id: providerId("pay") }))
    .nullable()
    .optional(),
});
const paymentSchema = z.object({
  id: providerId("pay"),
  order_id: providerId("order").nullable(),
  amount,
  currency: z.literal("INR"),
  status: z.enum(["created", "authorized", "captured", "refunded", "failed"]),
  created_at: z.number().int().positive().max(253402214399),
});
const refundSchema = z.object({
  id: providerId("rfnd"),
  payment_id: providerId("pay"),
  amount,
  currency: z.literal("INR"),
  status: z.enum(["pending", "processed", "failed"]),
  receipt: z.string().nullable().optional(),
});
export type RazorpayLink = z.infer<typeof linkSchema>;
export type RazorpayPayment = z.infer<typeof paymentSchema>;
export type RazorpayRefund = z.infer<typeof refundSchema>;

export function razorpayConfig(env = process.env) {
  const {
    RAZORPAY_KEY_ID: key,
    RAZORPAY_KEY_SECRET: secret,
    RAZORPAY_WEBHOOK_SECRET: webhook,
    RAZORPAY_TENANT: tenant,
  } = env;
  // This integration is opt-in and bound to one configured merchant. Never enable it in a shared demo.
  if (
    env.PUBLIC_DEMO_MODE === "true" ||
    env.DEMO_MODE === "true" ||
    !key ||
    !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(key) ||
    !secret ||
    !webhook ||
    !tenant ||
    !/^[\w-]{1,50}$/.test(tenant)
  )
    return undefined;
  if (key.startsWith("rzp_live_") && env.RAZORPAY_ALLOW_LIVE !== "true")
    return undefined;
  return {
    key,
    secret,
    webhook,
    tenant,
    mode: key.startsWith("rzp_test_") ? "test" : "live",
  };
}

export function validRazorpaySignature(
  raw: Buffer,
  signature: unknown,
  secret: string,
) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature))
    return false;
  return timingSafeEqual(
    Buffer.from(signature, "hex"),
    createHmac("sha256", secret).update(raw).digest(),
  );
}

export class RazorpayApi {
  constructor(
    private readonly config: NonNullable<ReturnType<typeof razorpayConfig>>,
    private readonly request = fetch,
  ) {}
  private async call(
    path: string,
    body?: unknown,
    idempotency?: string,
  ): Promise<unknown> {
    const response = await this.request("https://api.razorpay.com/v1" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(this.config.key + ":" + this.config.secret).toString(
            "base64",
          ),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(idempotency ? { "X-Refund-Idempotency": idempotency } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok)
      throw new Error("Razorpay request failed (" + response.status + ")");
    return response.json();
  }
  private async findLinks(
    parameter: "reference_id" | "payment_id",
    value: string,
  ) {
    const collection = z
      .object({ payment_links: z.array(z.unknown()) })
      .parse(
        await this.call(
          "/payment_links/?" + parameter + "=" + encodeURIComponent(value),
        ),
      );
    // Other payment links in a merchant account may use unrelated reference IDs.
    return collection.payment_links.flatMap((item) => {
      const parsed = linkSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  }
  async findLink(id: string) {
    return (await this.findLinks("reference_id", id)).find(
      (link) => link.reference_id === id,
    );
  }
  async findLinkByPayment(id: string) {
    providerId("pay").parse(id);
    return (await this.findLinks("payment_id", id)).find((link) =>
      link.payments?.some((payment) => payment.payment_id === id),
    );
  }
  async createLink(id: string, amount: number, description: string) {
    return linkSchema.parse(
      await this.call("/payment_links", {
        amount,
        currency: "INR",
        reference_id: id,
        description,
        accept_partial: false,
        notify: { sms: false, email: false },
        reminder_enable: false,
      }),
    );
  }
  async getLink(id: string) {
    return linkSchema.parse(
      await this.call("/payment_links/" + providerId("plink").parse(id)),
    );
  }
  async cancelLink(id: string) {
    return linkSchema.parse(
      await this.call(
        "/payment_links/" + providerId("plink").parse(id) + "/cancel",
        {},
      ),
    );
  }
  async getPayment(id: string) {
    return paymentSchema.parse(
      await this.call("/payments/" + providerId("pay").parse(id)),
    );
  }
  async createRefund(paymentId: string, id: string, amount: number) {
    return refundSchema.parse(
      await this.call(
        "/payments/" + providerId("pay").parse(paymentId) + "/refund",
        { amount, receipt: id, speed: "normal" },
        id,
      ),
    );
  }
  async getRefund(paymentId: string, refundId: string) {
    return refundSchema.parse(
      await this.call(
        "/payments/" +
          providerId("pay").parse(paymentId) +
          "/refunds/" +
          providerId("rfnd").parse(refundId),
      ),
    );
  }
  async listRefunds(paymentId: string) {
    const id = providerId("pay").parse(paymentId);
    const refunds: RazorpayRefund[] = [];
    for (let skip = 0; skip < 1000; skip += 100) {
      const page = z
        .object({ items: z.array(refundSchema).max(100) })
        .parse(
          await this.call(`/payments/${id}/refunds?count=100&skip=${skip}`),
        );
      refunds.push(...page.items);
      if (page.items.length < 100) return refunds;
    }
    throw new Error("Refund history exceeds the supported collection limit");
  }
  async settlements(date: string) {
    const [year, month, day] = date.split("-");
    const items: unknown[] = [];
    for (let skip = 0; skip < 2500; skip += 100) {
      const page = z
        .object({ items: z.array(z.unknown()).max(100) })
        .parse(
          await this.call(
            `/settlements/recon/combined?year=${year}&month=${month}&day=${day}&count=100&skip=${skip}`,
          ),
        );
      items.push(...page.items);
      if (page.items.length < 100)
        return { entity: "collection", count: items.length, items };
    }
    throw new Error(
      "Settlement report exceeds the supported daily import limit",
    );
  }
}
