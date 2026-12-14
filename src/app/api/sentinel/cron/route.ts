import { NextRequest, NextResponse } from "next/server";
import { runAutonomousCronPass } from "@/lib/sentinel";

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return true;
  const auth = request.headers.get("authorization") || "";
  return auth === `Bearer ${secret}`;
}

async function handleCron(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runAutonomousCronPass();
    return NextResponse.json(
      { ok: true, ranAt: new Date().toISOString(), ...result },
      { status: 200 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Autonomous cron pass failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return handleCron(request);
}

export async function POST(request: NextRequest) {
  return handleCron(request);
}

