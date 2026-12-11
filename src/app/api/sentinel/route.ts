import { NextRequest, NextResponse } from "next/server";
import { addSentinelRule, deleteSentinelRule, getSentinelState } from "@/lib/sentinel";
import type { SentinelTriggerType } from "@/lib/types";

export async function GET(request: NextRequest) {
  const wallet = request.nextUrl.searchParams.get("wallet")?.trim();
  if (!wallet) {
    return NextResponse.json({ error: "Missing wallet query param." }, { status: 400 });
  }
  const state = await getSentinelState(wallet);
  return NextResponse.json(state, { status: 200 });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      walletAddress?: string;
      mint?: string;
      symbol?: string;
      triggerType?: SentinelTriggerType;
      threshold?: number;
      action?: "stage_harvest" | "alert_only";
      note?: string;
    };

    if (!body.walletAddress || !body.mint || !body.symbol || !body.triggerType) {
      return NextResponse.json({ error: "Missing required rule fields." }, { status: 400 });
    }

    const rule = await addSentinelRule({
      walletAddress: body.walletAddress,
      mint: body.mint,
      symbol: body.symbol,
      triggerType: body.triggerType,
      threshold: Number(body.threshold ?? 0),
      action: body.action ?? "stage_harvest",
      note: body.note,
    });

    return NextResponse.json({ rule }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create sentinel rule.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id")?.trim();
  if (!id) {
    return NextResponse.json({ error: "Missing rule id." }, { status: 400 });
  }
  const deleted = await deleteSentinelRule(id);
  return NextResponse.json({ deleted }, { status: 200 });
}

