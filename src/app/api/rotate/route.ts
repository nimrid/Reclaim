import { NextResponse } from "next/server";
import { CoinGeckoError, fetchMegafilterRotateCandidates } from "@/lib/coingecko";

export async function GET() {
  try {
    const result = await fetchMegafilterRotateCandidates();
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof CoinGeckoError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    const message =
      err instanceof Error ? err.message : "Failed to load CoinGecko Megafilter rotation pools.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

