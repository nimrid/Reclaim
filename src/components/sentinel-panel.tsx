"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bell,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  Radio,
  Send,
  Trash2,
  Unlink,
  Zap,
} from "lucide-react";
import { cn, formatPct, formatRelativeTime, formatUsd } from "@/lib/format";
import type {
  SentinelLogEntry,
  SentinelRule,
  SentinelTriggerType,
  TokenHarvestItem,
} from "@/lib/types";

interface SentinelPanelProps {
  walletAddress: string;
  items: TokenHarvestItem[];
  refreshKey: number;
  onStageMints: (mints: string[]) => void;
  onRuleCountChange?: (count: number) => void;
}

const TRIGGER_LABELS: Record<SentinelTriggerType, string> = {
  pool_liquidity_below: "DEX liquidity drops below ($)",
  holders_drop_below: "30d holder trend drops below (%)",
  price_below: "Live price drops below ($)",
  price_above: "Live price rebounds above ($)",
};

export function SentinelPanel({
  walletAddress,
  items,
  refreshKey,
  onStageMints,
  onRuleCountChange,
}: SentinelPanelProps) {
  const [rules, setRules] = useState<SentinelRule[]>([]);
  const [logs, setLogs] = useState<SentinelLogEntry[]>([]);
  const [ticking, setTicking] = useState(false);
  const [autoWatch, setAutoWatch] = useState(false);
  const [adding, setAdding] = useState(false);

  // Per-user Telegram alert state
  const [tgConfigured, setTgConfigured] = useState(false);
  const [tgLink, setTgLink] = useState<{ chatId: string; username: string | null } | null>(null);
  const [tgPendingUrl, setTgPendingUrl] = useState<string | null>(null);
  const [tgSyncing, setTgSyncing] = useState(false);
  const [tgTestSent, setTgTestSent] = useState(false);
  const tgPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (tgPollRef.current) {
        clearInterval(tgPollRef.current);
        tgPollRef.current = null;
      }
    };
  }, [walletAddress]);

  const watchableTokens = useMemo(
    () => items.filter((i) => i.balance > 0 && !i.isPossibleNft).slice(0, 25),
    [items]
  );

  const [selectedMint, setSelectedMint] = useState<string>("");
  const [triggerType, setTriggerType] = useState<SentinelTriggerType>("pool_liquidity_below");
  const [thresholdInput, setThresholdInput] = useState<string>("50000");

  const effectiveSelectedMint = selectedMint || watchableTokens[0]?.mint || "";

  const loadState = useCallback(async () => {
    try {
      const [sentinelRes, tgRes] = await Promise.all([
        fetch(`/api/sentinel?wallet=${encodeURIComponent(walletAddress)}`),
        fetch(`/api/telegram?wallet=${encodeURIComponent(walletAddress)}`),
      ]);
      if (sentinelRes.ok) {
        const data = (await sentinelRes.json()) as { rules?: SentinelRule[]; logs?: SentinelLogEntry[] };
        setRules(data.rules ?? []);
        setLogs(data.logs ?? []);
      }
      if (tgRes.ok) {
        const tg = (await tgRes.json()) as {
          configured?: boolean;
          link?: { chatId: string; username: string | null } | null;
        };
        setTgConfigured(Boolean(tg.configured));
        setTgLink(tg.link ?? null);
      }
    } catch {
      // ignore transient errors
    }
  }, [walletAddress]);

  const handleConnectTelegram = async () => {
    try {
      const res = await fetch("/api/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress, action: "start_link" }),
      });
      const data = (await res.json()) as { deepLinkUrl?: string };
      if (!res.ok || !data.deepLinkUrl) return;
      setTgPendingUrl(data.deepLinkUrl);
      window.open(data.deepLinkUrl, "_blank", "noopener,noreferrer");

      // Poll Telegram getUpdates for 40 seconds so localhost links complete automatically once user taps Start
      if (tgPollRef.current) clearInterval(tgPollRef.current);
      setTgSyncing(true);
      let attempts = 0;
      tgPollRef.current = setInterval(async () => {
        attempts += 1;
        try {
          const syncRes = await fetch("/api/telegram", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ walletAddress, action: "sync" }),
          });
          const syncData = (await syncRes.json()) as {
            link?: { chatId: string; username: string | null } | null;
          };
          if (syncData.link) {
            setTgLink(syncData.link);
            setTgPendingUrl(null);
            setTgSyncing(false);
            if (tgPollRef.current) clearInterval(tgPollRef.current);
            tgPollRef.current = null;
          } else if (attempts >= 16) {
            setTgSyncing(false);
            if (tgPollRef.current) clearInterval(tgPollRef.current);
            tgPollRef.current = null;
          }
        } catch {
          if (attempts >= 16) {
            setTgSyncing(false);
            if (tgPollRef.current) clearInterval(tgPollRef.current);
            tgPollRef.current = null;
          }
        }
      }, 2500);
    } catch {
      setTgSyncing(false);
    }
  };

  const handleSendTestTelegram = async () => {
    const res = await fetch("/api/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ walletAddress, action: "test" }),
    });
    if (res.ok) {
      setTgTestSent(true);
      setTimeout(() => setTgTestSent(false), 2500);
    }
  };

  const handleDisconnectTelegram = async () => {
    await fetch("/api/telegram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ walletAddress, action: "disconnect" }),
    });
    setTgLink(null);
  };

  useEffect(() => {
    let active = true;
    const sync = async () => {
      try {
        const [sentinelRes, tgRes] = await Promise.all([
          fetch(`/api/sentinel?wallet=${encodeURIComponent(walletAddress)}`),
          fetch(`/api/telegram?wallet=${encodeURIComponent(walletAddress)}`),
        ]);
        if (!active) return;
        if (sentinelRes.ok) {
          const data = (await sentinelRes.json()) as {
            rules?: SentinelRule[];
            logs?: SentinelLogEntry[];
          };
          setRules(data.rules ?? []);
          setLogs(data.logs ?? []);
        }
        if (tgRes.ok) {
          const tg = (await tgRes.json()) as {
            configured?: boolean;
            link?: { chatId: string; username: string | null } | null;
          };
          setTgConfigured(Boolean(tg.configured));
          setTgLink(tg.link ?? null);
        }
      } catch {
        // ignore transient errors
      }
    };
    void sync();
    return () => {
      active = false;
    };
  }, [walletAddress, refreshKey]);

  useEffect(() => {
    onRuleCountChange?.(rules.length);
  }, [rules.length, onRuleCountChange]);

  const runTick = useCallback(async () => {
    if (ticking) return;
    setTicking(true);
    try {
      const res = await fetch("/api/sentinel/tick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ walletAddress }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          rules?: SentinelRule[];
          allLogs?: SentinelLogEntry[];
        };
        setRules(data.rules ?? []);
        setLogs(data.allLogs ?? []);
      }
    } finally {
      setTicking(false);
    }
  }, [walletAddress, ticking]);

  // Autonomous 60-second heartbeat when Auto-Watch is enabled
  useEffect(() => {
    if (!autoWatch || rules.length === 0) return;
    const timer = setInterval(() => {
      runTick();
    }, 60_000);
    return () => clearInterval(timer);
  }, [autoWatch, rules.length, runTick]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = watchableTokens.find((t) => t.mint === effectiveSelectedMint);
    if (!token || !thresholdInput.trim()) return;
    const threshold = Number(thresholdInput);
    if (!Number.isFinite(threshold)) return;

    await fetch("/api/sentinel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        walletAddress,
        mint: token.mint,
        symbol: token.symbol,
        triggerType,
        threshold,
        action: "stage_harvest",
      }),
    });

    setAdding(false);
    await loadState();
  };

  const handleDeleteRule = async (id: string) => {
    await fetch(`/api/sentinel?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadState();
  };

  const formatMetric = (type: SentinelTriggerType, val: number | null) => {
    if (val === null) return "Pending";
    if (type === "holders_drop_below") return formatPct(val);
    if (type === "pool_liquidity_below") return formatUsd(val, { compact: true });
    return formatUsd(val);
  };

  return (
    <section className="rounded-2xl border border-border bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
            <Radio
              className={cn(
                "h-3.5 w-3.5",
                autoWatch && rules.length > 0 ? "animate-pulse text-positive" : "text-muted-foreground"
              )}
            />
            <span>Autonomous Dec 31 Harvest Sentinel</span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Watches live CoinGecko WebSocket ticks, liquidity &amp; 30d holders against your rules—running a grounded AI Diagnosis, staging a harvest batch, and alerting you via Telegram DM when conditions trip.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoWatch((v) => !v)}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3.5 text-xs font-medium transition-colors duration-100 active:translate-y-px",
              autoWatch
                ? "border-positive-border bg-positive-soft text-positive"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            )}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>{autoWatch ? "Auto-Watch ON (60s)" : "Auto-Watch OFF"}</span>
          </button>

          <button
            type="button"
            disabled={ticking || rules.length === 0}
            onClick={runTick}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3.5 text-xs font-medium text-foreground transition-colors duration-100 hover:bg-surface-subtle active:translate-y-px disabled:opacity-45"
          >
            <Play className={cn("h-3 w-3", ticking && "animate-spin")} />
            <span>{ticking ? "Checking CoinGecko..." : "Run Check Now"}</span>
          </button>

          {watchableTokens.length > 0 && (
            <button
              type="button"
              onClick={() => setAdding((a) => !a)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Watch Rule</span>
            </button>
          )}
        </div>
      </div>

      {/* Per-User Telegram DM Alerts Bar */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Send className="h-3.5 w-3.5 text-foreground" />
          {tgLink ? (
            <span>
              Telegram DM active for{" "}
              <strong className="font-mono text-foreground">
                {tgLink.username ? `@${tgLink.username}` : `Chat ${tgLink.chatId}`}
              </strong>
              <span className="ml-2 hidden font-mono text-[11px] text-muted-foreground sm:inline">
                · Reply <code className="text-foreground">/status</code>{" "}
                <code className="text-foreground">/brief</code>{" "}
                <code className="text-foreground">/check</code> anytime
              </span>
            </span>
          ) : tgConfigured ? (
            <span>Link your personal Telegram for instant trigger alerts, daily wallet briefs, and 2-way /status, /brief &amp; /check commands.</span>
          ) : (
            <span>
              Add <code className="font-mono text-foreground">TELEGRAM_BOT_TOKEN</code> &amp;{" "}
              <code className="font-mono text-foreground">NEXT_PUBLIC_TELEGRAM_BOT_USERNAME</code> in{" "}
              <code className="font-mono text-foreground">.env.local</code> to enable per-user Telegram DMs.
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {tgLink ? (
            <>
              <button
                type="button"
                onClick={handleSendTestTelegram}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors duration-100 hover:bg-surface-subtle active:translate-y-px"
              >
                {tgTestSent ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-positive" />
                    <span>Sent!</span>
                  </>
                ) : (
                  <span>Send Test DM</span>
                )}
              </button>
              <button
                type="button"
                onClick={handleDisconnectTelegram}
                aria-label="Disconnect Telegram"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs text-muted-foreground transition-colors duration-100 hover:text-destructive active:translate-y-px"
              >
                <Unlink className="h-3.5 w-3.5" />
                <span>Disconnect</span>
              </button>
            </>
          ) : tgConfigured ? (
            <>
              {tgPendingUrl && (
                <a
                  href={tgPendingUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 items-center gap-1 px-2 text-xs text-positive underline underline-offset-2"
                >
                  <span>Open Telegram</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <button
                type="button"
                disabled={tgSyncing}
                onClick={handleConnectTelegram}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px disabled:opacity-60"
              >
                {tgSyncing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Waiting for Start in Telegram...</span>
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" />
                    <span>Connect Telegram</span>
                  </>
                )}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Inline Add Rule Form */}
      {adding && watchableTokens.length > 0 && (
        <form
          onSubmit={handleAddRule}
          className="mt-4 grid gap-2.5 rounded-xl border border-border bg-background p-3.5 sm:grid-cols-4"
        >
          <div>
            <label htmlFor="sentinel-token" className="block text-[11px] text-muted-foreground">
              Token
            </label>
            <select
              id="sentinel-token"
              value={effectiveSelectedMint}
              onChange={(e) => setSelectedMint(e.target.value)}
              className="mt-1 h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
            >
              {watchableTokens.map((t) => (
                <option key={t.mint} value={t.mint}>
                  {t.symbol} ({formatUsd(t.poolLiquidityUsd, { compact: true })} liq)
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="sentinel-trigger" className="block text-[11px] text-muted-foreground">
              Trigger Condition (Live CoinGecko)
            </label>
            <select
              id="sentinel-trigger"
              value={triggerType}
              onChange={(e) => {
                const next = e.target.value as SentinelTriggerType;
                setTriggerType(next);
                if (next === "holders_drop_below") setThresholdInput("-10");
                else if (next === "pool_liquidity_below") setThresholdInput("50000");
                else setThresholdInput("1.00");
              }}
              className="mt-1 h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
            >
              {(Object.keys(TRIGGER_LABELS) as SentinelTriggerType[]).map((k) => (
                <option key={k} value={k}>
                  {TRIGGER_LABELS[k]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label htmlFor="sentinel-threshold" className="block text-[11px] text-muted-foreground">
                Threshold
              </label>
              <input
                id="sentinel-threshold"
                type="number"
                step="any"
                value={thresholdInput}
                onChange={(e) => setThresholdInput(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-border bg-surface px-2.5 font-mono text-xs text-foreground"
              />
            </div>
            <button
              type="submit"
              className="h-9 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Active Rules + Cited Decision Log */}
      {rules.length === 0 && logs.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-border bg-background/60 px-4 py-4 text-xs text-muted-foreground">
          No active watch rules yet. Click <strong>Add Watch Rule</strong> above — or ask the AI Agent{" "}
          <em>&ldquo;Watch wNEAR and alert me if liquidity drops below $500k&rdquo;</em>.
        </div>
      ) : (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          {/* Active Watch Rules */}
          <div className="space-y-2">
            <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
              Active Watch Rules ({rules.length})
            </h3>
            {rules.map((rule) => (
              <div
                key={rule.id}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs",
                  rule.status === "triggered"
                    ? "border-destructive-border bg-destructive-soft/50"
                    : "border-border bg-background"
                )}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">{rule.symbol}</span>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 font-mono text-[10px] font-medium uppercase",
                        rule.status === "triggered"
                          ? "bg-destructive text-white"
                          : "bg-surface-subtle text-muted-foreground"
                      )}
                    >
                      {rule.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">
                    {TRIGGER_LABELS[rule.triggerType]}:{" "}
                    <span className="font-mono text-foreground">
                      {formatMetric(rule.triggerType, rule.threshold)}
                    </span>
                  </p>
                  {rule.lastEvaluatedAt && (
                    <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                      Last live check: {formatMetric(rule.triggerType, rule.lastObservedValue)} ·{" "}
                      {formatRelativeTime(rule.lastEvaluatedAt)}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => handleDeleteRule(rule.id)}
                  aria-label={`Remove rule for ${rule.symbol}`}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-subtle hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Cited Decision Log */}
          <div className="space-y-2">
            <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
              Cited Autonomous Decision Log ({logs.length})
            </h3>
            {logs.length === 0 ? (
              <div className="rounded-xl border border-border bg-background px-3.5 py-4 text-xs text-muted-foreground">
                Click <strong>Run Check Now</strong> to evaluate active rules against live CoinGecko data.
              </div>
            ) : (
              <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                {logs.slice(0, 8).map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-border bg-background px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        {entry.verdict === "TRIGGERED" ? (
                          <Bell className="h-3.5 w-3.5 text-destructive" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 text-positive" />
                        )}
                        {entry.verdict} · {entry.symbol}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {formatRelativeTime(entry.timestamp)}
                      </span>
                    </div>
                    <p className="mt-1 leading-relaxed text-muted-foreground">{entry.reason}</p>
                    {entry.aiDiagnosis && (
                      <div className="mt-2 rounded-lg border border-positive-border bg-positive-soft/45 px-2.5 py-2 text-[11px] leading-relaxed text-foreground">
                        <span className="font-mono text-[10px] font-medium text-positive uppercase">
                          AI Diagnosis ·{" "}
                        </span>
                        {entry.aiDiagnosis}
                      </div>
                    )}
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <code className="truncate font-mono text-[10px] text-muted-foreground">
                        GET {entry.coingeckoEndpoint}
                      </code>
                      {entry.stagedMints && entry.stagedMints.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onStageMints(entry.stagedMints!)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                        >
                          <Zap className="h-3 w-3" />
                          <span>Load Staged Harvest</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

