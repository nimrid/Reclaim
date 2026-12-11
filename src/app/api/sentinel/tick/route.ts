import { NextRequest, NextResponse } from "next/server";
import { runSentinelTick } from "@/lib/sentinel";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { walletAddress?: string };
    const wallet = body?.walletAddress?.trim();
    if (!wallet) {
      return NextResponse.json({ error: "Missing walletAddress." }, { status: 400 });
    }
    const result = await runSentinelTick(wallet);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Sentinel tick failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

