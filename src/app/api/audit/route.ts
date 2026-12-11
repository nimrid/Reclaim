import { NextRequest, NextResponse } from "next/server";
import { auditSolanaWallet } from "@/lib/agent-engine";
import { CoinGeckoError } from "@/lib/coingecko";

export async function GET(request: NextRequest) {
  const wallet = request.nextUrl.searchParams.get("wallet")?.trim();
  if (!wallet) {
    return NextResponse.json(
      { error: "Missing required query parameter: wallet", code: "BAD_REQUEST" },
      { status: 400 }
    );
  }

  try {
    const result = await auditSolanaWallet(wallet);
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (err instanceof CoinGeckoError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    const message = err instanceof Error ? err.message : "Failed to audit Solana wallet.";
    const status = message.toLowerCase().includes("invalid solana") ? 400 : 500;
    return NextResponse.json({ error: message, code: "AUDIT_ERROR" }, { status });
  }
}

