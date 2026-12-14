#!/usr/bin/env node
/**
 * Reclaim 24/7 Autonomous Sentinel Worker
 * Runs independently of any open browser tab:
 * - Evaluates all active Sentinel rules across persisted wallets against live CoinGecko data
 * - Runs grounded AI diagnosis + sends per-user Telegram DM alerts when rules trigger
 * - Polls 2-way Telegram commands (/status, /brief, /check)
 *
 * Usage: npm run sentinel
 */

const BASE_URL = (process.env.RECLAIM_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const INTERVAL_MS = Number(process.env.SENTINEL_INTERVAL_MS || 30_000);
const CRON_SECRET = process.env.CRON_SECRET?.trim() || "";

async function tick() {
  const headers = { "Content-Type": "application/json" };
  if (CRON_SECRET) headers.Authorization = `Bearer ${CRON_SECRET}`;

  try {
    const res = await fetch(`${BASE_URL}/api/sentinel/cron`, {
      method: "POST",
      headers,
    });
    const data = await res.json();
    if (!res.ok) {
      console.error(`[Sentinel] HTTP ${res.status}:`, data.error || data);
      return;
    }
    console.log(
      `[Sentinel ${new Date().toISOString()}] wallets=${data.walletsChecked} evaluated=${data.rulesEvaluated} triggered=${data.rulesTriggered} tg_cmds=${data.telegramUpdatesProcessed}`
    );
  } catch (err) {
    console.error(
      `[Sentinel] Unable to reach ${BASE_URL}/api/sentinel/cron — is Next.js running? (${
        err instanceof Error ? err.message : err
      })`
    );
  }
}

console.log(
  `[Reclaim Sentinel] Starting 24/7 autonomous worker -> ${BASE_URL}/api/sentinel/cron (every ${Math.round(
    INTERVAL_MS / 1000
  )}s)`
);
void tick();
setInterval(() => void tick(), INTERVAL_MS);

