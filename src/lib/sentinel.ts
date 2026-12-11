import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  fetchTokenHoldersChartSafe,
  fetchTokenInfoSafe,
} from "./coingecko";
import { formatPct, formatUsd } from "./format";
import type { SentinelLogEntry, SentinelRule, SentinelTriggerType } from "./types";

const STORE_PATH = path.join(process.cwd(), ".reclaim-sentinel.json");

export interface TelegramLink {
  walletAddress: string;
  chatId: string;
  username: string | null;
  linkedAt: string;
}

interface PendingTelegramLink {
  code: string;
  walletAddress: string;
  createdAt: string;
}

interface SentinelStore {
  rules: SentinelRule[];
  logs: SentinelLogEntry[];
  telegramLinks: Record<string, TelegramLink>;
  pendingLinks: PendingTelegramLink[];
  lastTelegramUpdateId: number;
}

async function readStore(): Promise<SentinelStore> {
  try {
    const raw = await fs.readFile(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<SentinelStore>;
    return {
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      telegramLinks:
        parsed.telegramLinks && typeof parsed.telegramLinks === "object"
          ? parsed.telegramLinks
          : {},
      pendingLinks: Array.isArray(parsed.pendingLinks) ? parsed.pendingLinks : [],
      lastTelegramUpdateId:
        typeof parsed.lastTelegramUpdateId === "number" ? parsed.lastTelegramUpdateId : 0,
    };
  } catch {
    return {
      rules: [],
      logs: [],
      telegramLinks: {},
      pendingLinks: [],
      lastTelegramUpdateId: 0,
    };
  }
}

async function writeStore(store: SentinelStore): Promise<void> {
  // Keep latest 100 log entries and non-expired pending codes
  const oneHourAgo = Date.now() - 60 * 60 * 1000;
  const trimmed: SentinelStore = {
    rules: store.rules,
    logs: store.logs.slice(0, 100),
    telegramLinks: store.telegramLinks,
    pendingLinks: store.pendingLinks.filter((p) => new Date(p.createdAt).getTime() > oneHourAgo),
    lastTelegramUpdateId: store.lastTelegramUpdateId,
  };
  await fs.writeFile(STORE_PATH, JSON.stringify(trimmed, null, 2), "utf8");
}

function getTelegramConfig() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const botUsername = (process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.trim() || "").replace(
    /^@/,
    ""
  );
  return { token, botUsername, configured: Boolean(token && botUsername) };
}

export async function getTelegramStatus(walletAddress: string): Promise<{
  configured: boolean;
  botUsername: string;
  link: TelegramLink | null;
}> {
  const { configured, botUsername } = getTelegramConfig();
  const store = await readStore();
  return {
    configured,
    botUsername,
    link: store.telegramLinks[walletAddress] ?? null,
  };
}

export async function createTelegramLinkCode(walletAddress: string): Promise<{
  code: string;
  deepLinkUrl: string;
}> {
  const { configured, botUsername } = getTelegramConfig();
  if (!configured) {
    throw new Error(
      "TELEGRAM_BOT_TOKEN and NEXT_PUBLIC_TELEGRAM_BOT_USERNAME must be set in .env to enable per-user Telegram alerts."
    );
  }
  const store = await readStore();
  const code = `rc_${crypto.randomBytes(6).toString("hex")}`;
  store.pendingLinks = store.pendingLinks.filter((p) => p.walletAddress !== walletAddress);
  store.pendingLinks.push({
    code,
    walletAddress,
    createdAt: new Date().toISOString(),
  });
  await writeStore(store);
  return {
    code,
    deepLinkUrl: `https://t.me/${botUsername}?start=${code}`,
  };
}

export async function disconnectTelegram(walletAddress: string): Promise<void> {
  const store = await readStore();
  delete store.telegramLinks[walletAddress];
  await writeStore(store);
}

export async function sendTelegramMessage(chatId: string, text: string): Promise<boolean> {
  const { token } = getTelegramConfig();
  if (!token) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "Markdown",
        disable_web_page_preview: true,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat?: { id: number | string; username?: string };
    from?: { username?: string };
  };
}

export async function processTelegramUpdate(update: TelegramUpdate): Promise<boolean> {
  const text = update.message?.text?.trim() || "";
  const chatId = update.message?.chat?.id ? String(update.message.chat.id) : "";
  if (!chatId || !text.startsWith("/start")) return false;

  const parts = text.split(/\s+/);
  const code = parts[1]?.trim();
  if (!code) return false;

  const store = await readStore();
  const pending = store.pendingLinks.find((p) => p.code === code);
  if (!pending) return false;

  const username = update.message?.from?.username || update.message?.chat?.username || null;
  store.telegramLinks[pending.walletAddress] = {
    walletAddress: pending.walletAddress,
    chatId,
    username,
    linkedAt: new Date().toISOString(),
  };
  store.pendingLinks = store.pendingLinks.filter((p) => p.code !== code);
  if (update.update_id > store.lastTelegramUpdateId) {
    store.lastTelegramUpdateId = update.update_id;
  }
  await writeStore(store);

  await sendTelegramMessage(
    chatId,
    `✅ *Reclaim Sentinel connected*\n\nWallet: \`${pending.walletAddress.slice(0, 6)}...${pending.walletAddress.slice(-6)}\`\n\nYou'll receive grounded CoinGecko alerts here whenever your watch rules trigger.`
  );
  return true;
}

/**
 * Polls Telegram getUpdates (zero-ngrok localhost support) to complete pending /start deep-links.
 */
export async function syncTelegramUpdates(walletAddress: string): Promise<TelegramLink | null> {
  const { token } = getTelegramConfig();
  const store = await readStore();
  if (!token) return store.telegramLinks[walletAddress] ?? null;

  try {
    const offset = store.lastTelegramUpdateId > 0 ? store.lastTelegramUpdateId + 1 : 0;
    const res = await fetch(
      `https://api.telegram.org/bot${token}/getUpdates?offset=${offset}&limit=25`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const payload = (await res.json()) as { ok?: boolean; result?: TelegramUpdate[] };
      for (const upd of payload.result ?? []) {
        await processTelegramUpdate(upd);
      }
    }
  } catch {
    // Ignore transient network errors
  }

  const fresh = await readStore();
  return fresh.telegramLinks[walletAddress] ?? null;
}

export async function sendTestTelegramAlert(walletAddress: string): Promise<boolean> {
  const store = await readStore();
  const link = store.telegramLinks[walletAddress];
  if (!link) return false;
  return sendTelegramMessage(
    link.chatId,
    `🔔 *Reclaim Sentinel Test Alert*\n\nYour Solana wallet \`${walletAddress.slice(0, 6)}...${walletAddress.slice(-6)}\` is live-connected. Triggered CoinGecko watch rules will arrive directly in this chat.`
  );
}

export async function getSentinelState(walletAddress: string): Promise<{
  rules: SentinelRule[];
  logs: SentinelLogEntry[];
}> {
  const store = await readStore();
  return {
    rules: store.rules.filter((r) => r.walletAddress === walletAddress),
    logs: store.logs.filter((l) => l.walletAddress === walletAddress).slice(0, 30),
  };
}

export async function addSentinelRule(input: {
  walletAddress: string;
  mint: string;
  symbol: string;
  triggerType: SentinelTriggerType;
  threshold: number;
  action?: "stage_harvest" | "alert_only";
  note?: string;
}): Promise<SentinelRule> {
  const store = await readStore();
  const rule: SentinelRule = {
    id: `sr_${crypto.randomBytes(5).toString("hex")}`,
    walletAddress: input.walletAddress,
    mint: input.mint,
    symbol: input.symbol,
    triggerType: input.triggerType,
    threshold: input.threshold,
    action: input.action ?? "stage_harvest",
    note: input.note?.trim() || "",
    active: true,
    status: "watching",
    createdAt: new Date().toISOString(),
    lastEvaluatedAt: null,
    lastObservedValue: null,
  };
  store.rules.unshift(rule);
  await writeStore(store);
  return rule;
}

export async function deleteSentinelRule(ruleId: string): Promise<boolean> {
  const store = await readStore();
  const before = store.rules.length;
  store.rules = store.rules.filter((r) => r.id !== ruleId);
  if (store.rules.length !== before) {
    await writeStore(store);
    return true;
  }
  return false;
}

async function notifyUserIfConfigured(
  store: SentinelStore,
  entry: SentinelLogEntry
): Promise<void> {
  // 1. Per-user Telegram DM (linked to this specific wallet)
  const tgLink = store.telegramLinks[entry.walletAddress];
  if (tgLink) {
    await sendTelegramMessage(
      tgLink.chatId,
      `🚨 *Reclaim Sentinel Triggered (${entry.symbol})*\n\n${entry.reason}\n\n• Wallet: \`${entry.walletAddress.slice(0, 6)}...${entry.walletAddress.slice(-6)}\`\n• Source: \`GET ${entry.coingeckoEndpoint}\`\n• Time: ${new Date(entry.timestamp).toUTCString()}\n\nOpen Reclaim to review & sign the staged harvest batch.`
    );
  }

  // 2. Optional workspace Discord/Slack webhook
  const url = process.env.SENTINEL_WEBHOOK_URL?.trim();
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: `🚨 **Reclaim Sentinel Triggered (${entry.symbol})**\n${entry.reason}\nSource: \`GET ${entry.coingeckoEndpoint}\` · ${entry.timestamp}`,
      }),
    });
  } catch {
    // Non-fatal webhook failure
  }
}

export async function runSentinelTick(walletAddress: string): Promise<{
  rules: SentinelRule[];
  newLogs: SentinelLogEntry[];
  allLogs: SentinelLogEntry[];
}> {
  const store = await readStore();
  const activeRules = store.rules.filter(
    (r) => r.walletAddress === walletAddress && r.active
  );

  const newLogs: SentinelLogEntry[] = [];
  const now = new Date().toISOString();

  for (const rule of activeRules) {
    let observedValue: number | null = null;
    let endpoint = `/onchain/networks/solana/tokens/${rule.mint}`;
    let tripped = false;
    let reason = "";

    if (rule.triggerType === "holders_drop_below") {
      const holders = await fetchTokenHoldersChartSafe(rule.mint);
      if (holders && holders.trendPct !== null) {
        observedValue = holders.trendPct;
        endpoint = holders.citation.endpoint;
        tripped = observedValue <= rule.threshold;
        reason = tripped
          ? `${rule.symbol} 30d holder trend fell to ${formatPct(observedValue)} (threshold ${formatPct(rule.threshold)}) — staged for harvest.`
          : `${rule.symbol} 30d holder trend is ${formatPct(observedValue)} (safe above ${formatPct(rule.threshold)}).`;
      }
    } else {
      const info = await fetchTokenInfoSafe(rule.mint);
      if (info) {
        endpoint = info.citation.endpoint;
        const attrs = info.data?.data?.attributes;
        if (rule.triggerType === "pool_liquidity_below") {
          const liq = Number(attrs?.total_reserve_in_usd ?? 0);
          observedValue = Number.isFinite(liq) ? liq : 0;
          tripped = observedValue <= rule.threshold;
          reason = tripped
            ? `${rule.symbol} Solana DEX liquidity dropped to ${formatUsd(observedValue, { compact: true })} (below ${formatUsd(rule.threshold, { compact: true })}) — staged exit before pool dries up.`
            : `${rule.symbol} DEX liquidity is ${formatUsd(observedValue, { compact: true })} (healthy above ${formatUsd(rule.threshold, { compact: true })}).`;
        } else if (rule.triggerType === "price_below") {
          const price = Number(attrs?.price_usd ?? 0);
          observedValue = Number.isFinite(price) ? price : 0;
          tripped = observedValue > 0 && observedValue <= rule.threshold;
          reason = tripped
            ? `${rule.symbol} live price hit ${formatUsd(observedValue)} (≤ ${formatUsd(rule.threshold)}) — dip window open to harvest tax loss.`
            : `${rule.symbol} live price is ${formatUsd(observedValue)} (above trigger ${formatUsd(rule.threshold)}).`;
        } else if (rule.triggerType === "price_above") {
          const price = Number(attrs?.price_usd ?? 0);
          observedValue = Number.isFinite(price) ? price : 0;
          tripped = observedValue >= rule.threshold;
          reason = tripped
            ? `${rule.symbol} rebounded to ${formatUsd(observedValue)} (≥ ${formatUsd(rule.threshold)}) — exit target reached.`
            : `${rule.symbol} live price is ${formatUsd(observedValue)} (below target ${formatUsd(rule.threshold)}).`;
        }
      }
    }

    if (observedValue === null) continue;

    rule.lastEvaluatedAt = now;
    rule.lastObservedValue = observedValue;
    rule.status = tripped ? "triggered" : "watching";

    const logEntry: SentinelLogEntry = {
      id: `sl_${crypto.randomBytes(5).toString("hex")}`,
      timestamp: now,
      walletAddress,
      ruleId: rule.id,
      mint: rule.mint,
      symbol: rule.symbol,
      verdict: tripped ? "TRIGGERED" : "EVALUATED",
      observedValue,
      threshold: rule.threshold,
      triggerType: rule.triggerType,
      reason,
      coingeckoEndpoint: endpoint,
      stagedMints: tripped && rule.action === "stage_harvest" ? [rule.mint] : undefined,
    };

    newLogs.push(logEntry);
    store.logs.unshift(logEntry);

    if (tripped) {
      await notifyUserIfConfigured(store, logEntry);
    }
  }

  await writeStore(store);

  return {
    rules: store.rules.filter((r) => r.walletAddress === walletAddress),
    newLogs,
    allLogs: store.logs.filter((l) => l.walletAddress === walletAddress).slice(0, 30),
  };
}

/**
 * Evaluates a live CoinGecko WebSocket G1 tick directly against active watching rules
 * for real-time (<2s) Sentinel + per-user Telegram DM alerts without waiting for polling.
 */
export async function evaluateLiveTickForSentinel(
  walletAddress: string,
  tick: { mint: string; priceUsd: number; poolLiquidityUsd: number | null }
): Promise<SentinelLogEntry[]> {
  const store = await readStore();
  const candidates = store.rules.filter(
    (r) =>
      r.walletAddress === walletAddress &&
      r.active &&
      r.status === "watching" &&
      r.mint === tick.mint &&
      r.triggerType !== "holders_drop_below"
  );

  if (candidates.length === 0) return [];

  const triggeredLogs: SentinelLogEntry[] = [];
  const now = new Date().toISOString();

  for (const rule of candidates) {
    let observedValue: number | null = null;
    let tripped = false;
    let reason = "";

    if (rule.triggerType === "pool_liquidity_below" && tick.poolLiquidityUsd !== null) {
      observedValue = tick.poolLiquidityUsd;
      tripped = observedValue <= rule.threshold;
      if (tripped) {
        reason = `[Live WS G1] ${rule.symbol} DEX liquidity dropped to ${formatUsd(observedValue, { compact: true })} (≤ ${formatUsd(rule.threshold, { compact: true })}) — staged exit immediately.`;
      }
    } else if (rule.triggerType === "price_below" && tick.priceUsd > 0) {
      observedValue = tick.priceUsd;
      tripped = observedValue <= rule.threshold;
      if (tripped) {
        reason = `[Live WS G1] ${rule.symbol} live price hit ${formatUsd(observedValue)} (≤ ${formatUsd(rule.threshold)}) — tax-loss harvest window triggered.`;
      }
    } else if (rule.triggerType === "price_above" && tick.priceUsd > 0) {
      observedValue = tick.priceUsd;
      tripped = observedValue >= rule.threshold;
      if (tripped) {
        reason = `[Live WS G1] ${rule.symbol} rebounded to ${formatUsd(observedValue)} (≥ ${formatUsd(rule.threshold)}) — exit target reached.`;
      }
    }

    if (observedValue === null) continue;
    rule.lastEvaluatedAt = now;
    rule.lastObservedValue = observedValue;

    if (tripped) {
      rule.status = "triggered";
      const entry: SentinelLogEntry = {
        id: `sl_${crypto.randomBytes(5).toString("hex")}`,
        timestamp: now,
        walletAddress,
        ruleId: rule.id,
        mint: rule.mint,
        symbol: rule.symbol,
        verdict: "TRIGGERED",
        observedValue,
        threshold: rule.threshold,
        triggerType: rule.triggerType,
        reason,
        coingeckoEndpoint: "WSS stream.coingecko.com/v1 (OnchainSimpleTokenPrice G1)",
        stagedMints: rule.action === "stage_harvest" ? [rule.mint] : undefined,
      };
      store.logs.unshift(entry);
      triggeredLogs.push(entry);
      await notifyUserIfConfigured(store, entry);
    }
  }

  if (triggeredLogs.length > 0) {
    await writeStore(store);
  }

  return triggeredLogs;
}

