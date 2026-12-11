import { NextRequest, NextResponse } from "next/server";
import { runGroundedLlmAgent } from "@/lib/llm-agent";
import type { WalletAuditResult } from "@/lib/types";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      audit?: WalletAuditResult;
      message?: string;
      history?: Array<{ role: "user" | "assistant"; content: string }>;
    };

    if (!body?.audit?.walletAddress || !body?.message?.trim()) {
      return NextResponse.json(
        { error: "Missing required fields: audit and message." },
        { status: 400 }
      );
    }

    const result = await runGroundedLlmAgent(
      body.audit,
      body.message.trim(),
      Array.isArray(body.history) ? body.history : []
    );

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Agent reasoning failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

