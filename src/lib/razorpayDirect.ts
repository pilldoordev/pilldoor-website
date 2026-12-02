import crypto from "node:crypto";
import type { ResolvedWebsiteOrderItem } from "@/lib/websiteOrderProxy";

const RAZORPAY_API_BASE = "https://api.razorpay.com/v1";

export interface DirectRazorpayCredentials {
  keyId: string;
  keySecret: string;
}

/**
 * Read RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET from environment if both are configured.
 */
export function getDirectRazorpayCredentials(): DirectRazorpayCredentials | null {
  const keyId = (process.env.RAZORPAY_KEY_ID ?? "").trim().replace(/^['"]|['"]$/g, "");
  const keySecret = (process.env.RAZORPAY_KEY_SECRET ?? "").trim().replace(/^['"]|['"]$/g, "");
  if (!keyId || !keySecret) return null;
  return { keyId, keySecret };
}

/**
 * Compute exact INR total and paise amount from resolved catalog items.
 */
export function calculateItemsTotal(items: ResolvedWebsiteOrderItem[]): {
  totalAmount: number;
  amountPaise: number;
} {
  const amountPaise = items.reduce(
    (sum, item) => sum + Math.round(item.unit_price * 100) * item.quantity,
    0
  );
  return {
    totalAmount: Number((amountPaise / 100).toFixed(2)),
    amountPaise,
  };
}

/**
 * Create a Razorpay order directly via Razorpay REST API with auto-capture enabled.
 */
export async function createDirectRazorpayOrder(params: {
  creds: DirectRazorpayCredentials;
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ id: string; amount: number; currency: string }> {
  const { creds, amountPaise, receipt, notes } = params;
  const auth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString("base64");

  const res = await fetch(`${RAZORPAY_API_BASE}/orders`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency: "INR",
      receipt: receipt.slice(0, 40),
      payment_capture: 1,
      notes,
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    amount?: number;
    currency?: string;
    error?: { description?: string };
  };

  if (!res.ok || !data.id) {
    const detail = data?.error?.description || `Razorpay error (HTTP ${res.status})`;
    throw new Error(detail);
  }

  return {
    id: data.id,
    amount: Number(data.amount ?? amountPaise),
    currency: data.currency || "INR",
  };
}

/**
 * Verify Razorpay Checkout payment signature using HMAC-SHA256.
 */
export function verifyDirectRazorpaySignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}): boolean {
  const { orderId, paymentId, signature, keySecret } = params;
  if (!orderId || !paymentId || !signature || !keySecret) return false;

  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signature.trim(), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}
