import { NextResponse } from "next/server";
import {
  calculateItemsTotal,
  createDirectRazorpayOrder,
  getDirectRazorpayCredentials,
} from "@/lib/razorpayDirect";
import {
  buildPharmaBackendHeaders,
  getPharmaBackendBaseUrl,
  resolveCatalogItems,
} from "@/lib/websiteOrderProxy";

interface RazorpayInitBody {
  customer_name?: string;
  customer_phone?: string;
  items?: unknown;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as RazorpayInitBody;
    const customerName = (body.customer_name ?? "").trim();
    const customerPhone = (body.customer_phone ?? "").trim();

    if (customerName.length < 2 || customerPhone.replace(/\D/g, "").length < 7) {
      return NextResponse.json(
        { error: "Please enter your name and mobile number before initiating payment." },
        { status: 400 }
      );
    }

    const { items: resolvedItems, error: itemError } = resolveCatalogItems(body.items);
    if (itemError) {
      return NextResponse.json({ error: itemError }, { status: 400 });
    }

    // Direct Razorpay integration when RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET are set on website
    const directCreds = getDirectRazorpayCredentials();
    if (directCreds) {
      const { totalAmount, amountPaise } = calculateItemsTotal(resolvedItems);
      if (amountPaise <= 0) {
        return NextResponse.json({ error: "Order total must be greater than zero." }, { status: 400 });
      }

      const receipt = `WEB-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const rzpOrder = await createDirectRazorpayOrder({
        creds: directCreds,
        amountPaise,
        receipt,
        notes: {
          source: "pilldoor-website",
          customer_name: customerName.slice(0, 60),
          customer_phone: customerPhone.slice(0, 30),
        },
      });

      return NextResponse.json(
        {
          razorpay_order_id: rzpOrder.id,
          key_id: directCreds.keyId,
          amount_paise: rzpOrder.amount,
          currency: rzpOrder.currency,
          total_amount: totalAmount,
        },
        { status: 200 }
      );
    }

    const backendUrl = getPharmaBackendBaseUrl();
    if (!backendUrl) {
      return NextResponse.json(
        { error: "Order service is not configured (PHARMA_BACKEND_URL missing)." },
        { status: 503 }
      );
    }

    const upstreamRes = await fetch(`${backendUrl}/api/v1/orders/website/razorpay/initiate`, {
      method: "POST",
      headers: buildPharmaBackendHeaders(),
      body: JSON.stringify({
        customer_name: customerName,
        customer_phone: customerPhone,
        items: resolvedItems,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const data = await upstreamRes.json().catch(() => ({}));
    if (!upstreamRes.ok) {
      const detail =
        typeof data?.detail === "string"
          ? data.detail
          : "Online payment gateway is currently unavailable. Please use Cash on Delivery.";
      return NextResponse.json({ error: detail }, { status: upstreamRes.status || 502 });
    }

    return NextResponse.json(data, { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Website Razorpay initiate error:", message);
    return NextResponse.json(
      { error: "Unable to initialize online payment. Please try Cash on Delivery." },
      { status: 502 }
    );
  }
}
