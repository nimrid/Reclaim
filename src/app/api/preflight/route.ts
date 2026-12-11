import { NextRequest, NextResponse } from "next/server";
import { CoinGeckoError, fetchLiveTokenPrices } from "@/lib/coingecko";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { mints?: string[] };
    const mints = Array.isArray(body?.mints) ? body.mints.filter(Boolean) : [];
    if (mints.length === 0) {
      return NextResponse.json({ error: "No token mints provided." }, { status: 400 });
    }

    const result = await fetchLiveTokenPrices(mints);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof CoinGeckoError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to verify live token prices.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

