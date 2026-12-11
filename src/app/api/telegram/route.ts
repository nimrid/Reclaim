import { NextRequest, NextResponse } from "next/server";
import {
  createTelegramLinkCode,
  disconnectTelegram,
  getTelegramStatus,
  sendTestTelegramAlert,
  syncTelegramUpdates,
} from "@/lib/sentinel";

export async function GET(request: NextRequest) {
  const wallet = request.nextUrl.searchParams.get("wallet")?.trim();
  if (!wallet) {
    return NextResponse.json({ error: "Missing wallet query param." }, { status: 400 });
  }
  const status = await getTelegramStatus(wallet);
  return NextResponse.json(status, { status: 200 });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      walletAddress?: string;
      action?: "start_link" | "sync" | "test" | "disconnect";
    };

    const wallet = body?.walletAddress?.trim();
    if (!wallet || !body?.action) {
      return NextResponse.json({ error: "Missing walletAddress or action." }, { status: 400 });
    }

    if (body.action === "start_link") {
      const linkData = await createTelegramLinkCode(wallet);
      return NextResponse.json(linkData, { status: 200 });
    }

    if (body.action === "sync") {
      const link = await syncTelegramUpdates(wallet);
      return NextResponse.json({ link }, { status: 200 });
    }

    if (body.action === "test") {
      const sent = await sendTestTelegramAlert(wallet);
      return NextResponse.json({ sent }, { status: sent ? 200 : 400 });
    }

    if (body.action === "disconnect") {
      await disconnectTelegram(wallet);
      return NextResponse.json({ disconnected: true }, { status: 200 });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Telegram action failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

