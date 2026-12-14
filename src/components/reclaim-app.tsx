"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import {
  AlertCircle,
  ArrowRight,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Flame,
  Info,
  Layers,
  Loader2,
  Newspaper,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wallet,
} from "lucide-react";
import {
  cn,
  formatPct,
  formatRelativeTime,
  formatSol,
  formatTokenAmount,
  formatUsd,
  truncateAddress,
} from "@/lib/format";
import {
  buildCsvContent,
  buildWithdrawExcessLamportsTransactions,
  triggerFileDownload,
} from "@/lib/solana-exec";
import type {
  AgentGoalResponse,
  DisposalReceiptRow,
  HarvestBucket,
  TokenHarvestItem,
  WalletAuditResult,
} from "@/lib/types";
import { CitationDrawer } from "./citation-drawer";
import { PreflightModal } from "./preflight-modal";
import { SentinelPanel } from "./sentinel-panel";
import { Sparkline } from "./sparkline";

type FilterTab = "all" | HarvestBucket;
type WorkspaceTab = "positions" | "agent" | "sentinel";

interface AgentTurn {
  id: string;
  userMessage: string;
  response: AgentGoalResponse;
}

const AGENT_SUGGESTIONS = [
  "Deep-research my top protected token — hold or harvest?",
  "What CoinGecko Megafilter blue-chips should I rotate into?",
  "Only burn dead accounts for SOL rent, protect active ecosystems",
  "Watch my top token and alert me if liquidity drops below $500k",
];

export function ReclaimApp() {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const { setVisible } = useWalletModal();

  const [addressInput, setAddressInput] = useState("");
  const [audit, setAudit] = useState<WalletAuditResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState(0);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  const [selectedMints, setSelectedMints] = useState<Set<string>>(new Set());
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>("positions");
  const [activeTab, setActiveTab] = useState<FilterTab>("all");
  const [taxRatePct, setTaxRatePct] = useState<number>(32);
  const [tableSearch, setTableSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(40);
  const [inspectedItem, setInspectedItem] = useState<TokenHarvestItem | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);

  const [goalInput, setGoalInput] = useState("");
  const [agentLoading, setAgentLoading] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentTurns, setAgentTurns] = useState<AgentTurn[]>([]);
  const [agentHistory, setAgentHistory] = useState<
    Array<{ role: "user" | "assistant"; content: string }>
  >([]);
  const [sentinelRefreshKey, setSentinelRefreshKey] = useState(0);
  const [sentinelRuleCount, setSentinelRuleCount] = useState(0);
  const [briefSending, setBriefSending] = useState(false);
  const [briefNotice, setBriefNotice] = useState<string | null>(null);
  const [wsLive, setWsLive] = useState(false);
  const [priceFlash, setPriceFlash] = useState<Record<string, "up" | "down">>({});
  const [sweepingRent, setSweepingRent] = useState(false);
  const [sweepResult, setSweepResult] = useState<{
    sigs: string[];
    reclaimedSol: number;
    count: number;
  } | null>(null);
  const [sweepError, setSweepError] = useState<string | null>(null);
  const autoAuditedWalletRef = useRef<string | null>(null);
  const auditedTaxYear = audit?.auditedAt ? new Date(audit.auditedAt).getUTCFullYear() : null;

  const runAudit = useCallback(async (walletAddress: string) => {
    const clean = walletAddress.trim();
    if (!clean) return;
    setLoading(true);
    setLoadingStep(0);
    setError(null);
    setAgentTurns([]);

    try {
      const res = await fetch(`/api/audit?wallet=${encodeURIComponent(clean)}`);
      const data = await res.json();
      if (!res.ok) {
        setAudit(null);
        setError({
          message: data.error || "Unable to complete live audit.",
          code: data.code,
        });
        return;
      }

      const result = data as WalletAuditResult;
      setAudit(result);
      setSelectedMints(new Set(result.recommendedBatchMints));
      setWorkspaceTab("positions");
      setActiveTab("all");
      setTableSearch("");
      setVisibleCount(40);
      setAgentHistory([]);
      setAgentTurns([]);
      setAgentError(null);
      setSweepResult(null);
      setSweepError(null);
      setBriefNotice(null);
    } catch (err) {
      setAudit(null);
      setError({
        message: err instanceof Error ? err.message : "Network error while contacting API.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  // Auto-populate and audit when a user connects their Solana wallet
  useEffect(() => {
    if (!connected || !publicKey) return;
    const addr = publicKey.toBase58();
    if (autoAuditedWalletRef.current === addr) return;
    autoAuditedWalletRef.current = addr;
    const timer = setTimeout(() => {
      setAddressInput(addr);
      void runAudit(addr);
    }, 0);
    return () => clearTimeout(timer);
  }, [connected, publicKey, runAudit]);

  // Subtle step progress indicator during live CoinGecko + RPC fetch
  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => {
      setLoadingStep((s) => (s < 2 ? s + 1 : s));
    }, 1100);
    return () => clearInterval(timer);
  }, [loading]);

  // Live CoinGecko WebSocket (OnchainSimpleTokenPrice / G1 + CGSimplePrice / C1) via server-side SSE proxy
  const streamWallet = audit?.walletAddress ?? "";
  const streamMintsKey = useMemo(() => {
    if (!audit) return "";
    return audit.items
      .filter((i) => i.balance > 0 && !i.isPossibleNft && i.poolLiquidityUsd > 0)
      .slice(0, 20)
      .map((i) => i.mint)
      .join(",");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audit?.walletAddress, audit?.auditedAt]);

  useEffect(() => {
    if (!streamMintsKey) return;

    const es = new EventSource(
      `/api/stream?mints=${encodeURIComponent(streamMintsKey)}&wallet=${encodeURIComponent(
        streamWallet
      )}`
    );

    es.addEventListener("status", (e) => {
      try {
        const st = JSON.parse((e as MessageEvent).data) as { state?: string };
        setWsLive(st.state === "subscribed");
      } catch {
        // ignore
      }
    });

    es.addEventListener("sol_price", (e) => {
      try {
        const data = JSON.parse((e as MessageEvent).data) as { priceUsd?: number };
        if (typeof data.priceUsd === "number" && data.priceUsd > 0) {
          const nextSol = data.priceUsd;
          setAudit((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              solPriceUsd: nextSol,
              totalReclaimableRentUsd: prev.totalReclaimableRentSol * nextSol,
              totalExcessRentUsd: prev.totalExcessRentSol * nextSol,
              items: prev.items.map((item) => ({
                ...item,
                reclaimableRentUsd: item.reclaimableRentSol * nextSol,
              })),
            };
          });
        }
      } catch {
        // ignore
      }
    });

    es.addEventListener("sentinel_triggered", () => {
      setSentinelRefreshKey((k) => k + 1);
    });

    es.addEventListener("tick", (e) => {
      try {
        const tick = JSON.parse((e as MessageEvent).data) as {
          mint: string;
          priceUsd: number;
          priceChange24hPct: number | null;
          poolLiquidityUsd: number | null;
          volume24hUsd: number | null;
        };

        setAudit((prev) => {
          if (!prev) return prev;
          let direction: "up" | "down" | null = null;
          const nextItems = prev.items.map((item) => {
            if (item.mint !== tick.mint) return item;
            if (tick.priceUsd > item.priceUsd) direction = "up";
            else if (tick.priceUsd < item.priceUsd) direction = "down";
            const nextValueUsd = item.balance * tick.priceUsd;
            const deltaUsd = nextValueUsd - item.valueUsd;
            return {
              ...item,
              priceUsd: tick.priceUsd,
              valueUsd: nextValueUsd,
              unrealizedPnlUsd: item.unrealizedPnlUsd + deltaUsd,
              h24PriceChangePct: tick.priceChange24hPct ?? item.h24PriceChangePct,
              poolLiquidityUsd:
                tick.poolLiquidityUsd && tick.poolLiquidityUsd > 0
                  ? tick.poolLiquidityUsd
                  : item.poolLiquidityUsd,
              volume24hUsd: tick.volume24hUsd ?? item.volume24hUsd,
            };
          });

          if (direction) {
            const dir = direction;
            setPriceFlash((f) => ({ ...f, [tick.mint]: dir }));
            setTimeout(() => {
              setPriceFlash((f) => {
                const copy = { ...f };
                delete copy[tick.mint];
                return copy;
              });
            }, 350);
          }

          return { ...prev, items: nextItems };
        });
      } catch {
        // ignore malformed ticks
      }
    });

    es.onerror = () => {
      setWsLive(false);
    };

    return () => {
      es.close();
      setWsLive(false);
    };
  }, [streamMintsKey, streamWallet]);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runAudit(addressInput);
  };

  const toggleMint = (mint: string) => {
    setSelectedMints((prev) => {
      const next = new Set(prev);
      if (next.has(mint)) next.delete(mint);
      else next.add(mint);
      return next;
    });
  };

  const handleAgentGoal = async (promptText: string) => {
    if (!audit || !promptText.trim() || agentLoading) return;
    const trimmed = promptText.trim();
    setAgentLoading(true);
    setAgentError(null);
    setGoalInput("");

    try {
      // Send a slimmed audit payload so whale wallets (600+ accounts) stay fast and well under body limits
      const slimAudit: WalletAuditResult = {
        ...audit,
        items: audit.items.slice(0, 120).map((item) => ({
          ...item,
          citations: [],
          holdersSparkline: [],
          priceSparkline30d: [],
        })),
      };

      const res = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audit: slimAudit,
          message: trimmed,
          history: agentHistory,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAgentError(data.error || "Agent request failed.");
        return;
      }

      const response = data as AgentGoalResponse;
      setAgentTurns((prev) => [
        ...prev,
        { id: `${Date.now()}`, userMessage: trimmed, response },
      ]);
      setAgentHistory((prev) => [
        ...prev.slice(-6),
        { role: "user", content: trimmed },
        { role: "assistant", content: response.reply },
      ]);

      if (response.selectedMints !== null) {
        setSelectedMints(new Set(response.selectedMints));
      }
      if (response.createdRule) {
        setSentinelRefreshKey((k) => k + 1);
      }
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : "Network error contacting agent.");
    } finally {
      setAgentLoading(false);
    }
  };

  const selectedItems = useMemo(() => {
    if (!audit) return [];
    return audit.items.filter((i) => selectedMints.has(i.mint));
  }, [audit, selectedMints]);

  const selectedMetrics = useMemo(() => {
    const lossUsd = selectedItems.reduce((acc, i) => acc + Math.max(0, -i.unrealizedPnlUsd), 0);
    const rentSol = selectedItems.reduce((acc, i) => acc + i.reclaimableRentSol, 0);
    const swapUsd = selectedItems
      .filter((i) => i.bucket === "swap_harvest")
      .reduce((acc, i) => acc + i.valueUsd, 0);
    // Short-term (and unknown) losses offset at user's marginal rate; long-term at 15% LTCG
    const estTaxSavingsUsd = selectedItems.reduce((acc, i) => {
      const loss = Math.max(0, -i.unrealizedPnlUsd);
      const rate = i.holdingPeriod === "long_term" ? 0.15 : taxRatePct / 100;
      return acc + loss * rate;
    }, 0);
    return { lossUsd, rentSol, swapUsd, estTaxSavingsUsd };
  }, [selectedItems, taxRatePct]);

  const filteredItems = useMemo(() => {
    if (!audit) return [];
    const q = tableSearch.trim().toLowerCase();
    return audit.items.filter((i) => {
      if (activeTab !== "all" && i.bucket !== activeTab) return false;
      if (!q) return true;
      return (
        i.symbol.toLowerCase().includes(q) ||
        i.name.toLowerCase().includes(q) ||
        i.mint.toLowerCase().includes(q)
      );
    });
  }, [audit, activeTab, tableSearch]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount]
  );

  const offsetRatioPct = useMemo(() => {
    if (!audit || audit.realizedPnlUsd <= 0) return 0;
    return Math.min(100, (selectedMetrics.lossUsd / audit.realizedPnlUsd) * 100);
  }, [audit, selectedMetrics.lossUsd]);

  const handleSweepExcessRent = async () => {
    if (!audit || audit.excessRentAccounts.length === 0) return;
    if (!connected || !publicKey) {
      setVisible(true);
      return;
    }
    if (publicKey.toBase58().toLowerCase() !== audit.walletAddress.toLowerCase()) {
      setSweepError("Connect the audited wallet to sweep excess rent lamports.");
      return;
    }

    setSweepingRent(true);
    setSweepError(null);
    setSweepResult(null);
    const sigs: string[] = [];

    try {
      const batches = await buildWithdrawExcessLamportsTransactions(
        connection,
        publicKey,
        audit.excessRentAccounts
      );

      for (const batch of batches) {
        const sig = await sendTransaction(batch.transaction, connection);
        await connection.confirmTransaction(
          {
            signature: sig,
            blockhash: batch.blockhash,
            lastValidBlockHeight: batch.lastValidBlockHeight,
          },
          "confirmed"
        );
        sigs.push(sig);
      }

      setSweepResult({
        sigs,
        reclaimedSol: audit.totalExcessRentSol,
        count: audit.excessRentAccounts.length,
      });
      await runAudit(audit.walletAddress);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Excess rent sweep failed.";
      if (
        !msg.toLowerCase().includes("user rejected") &&
        !msg.toLowerCase().includes("rejected the request")
      ) {
        setSweepError(msg);
      }
    } finally {
      setSweepingRent(false);
    }
  };

  const handleSendDailyBrief = async () => {
    if (!audit || briefSending) return;
    setBriefSending(true);
    setBriefNotice(null);
    try {
      const res = await fetch("/api/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress: audit.walletAddress,
          action: "daily_brief",
          verdict: audit.agentVerdict,
          insights: audit.dailyBrief,
        }),
      });
      const data = (await res.json()) as { sent?: boolean; error?: string };
      if (res.ok && data.sent) {
        setBriefNotice("Daily brief sent to your Telegram DM.");
      } else {
        setBriefNotice(data.error || "Connect Telegram in the Sentinel & Telegram tab first.");
      }
    } catch {
      setBriefNotice("Could not send Telegram brief.");
    } finally {
      setBriefSending(false);
    }
  };

  const handleExportPlanCsv = () => {
    if (!audit || selectedItems.length === 0) return;
    const rows: DisposalReceiptRow[] = selectedItems.map((item) => ({
      disposedAt: new Date().toISOString(),
      mint: item.mint,
      symbol: item.symbol,
      name: item.name,
      action: item.bucket === "swap_harvest" ? "SWAP_HARVEST" : "BURN_CLOSE",
      quantity: item.balance,
      costBasisUsd: item.costBasisUsd,
      fairMarketValueUsd: item.valueUsd,
      realizedLossUsd: Math.max(0, -item.unrealizedPnlUsd),
      reclaimedRentSol: item.reclaimableRentSol,
      txSignature: "PLANNED_BATCH",
      coingeckoCitation: item.citations[0]?.endpoint ?? "/onchain/wallets/pnl",
    }));
    triggerFileDownload(
      `reclaim-plan-${audit.walletAddress.slice(0, 6)}.csv`,
      buildCsvContent(rows),
      "text/csv;charset=utf-8;"
    );
  };

  return (
    <main className="mx-auto max-w-6xl px-4 pb-32 pt-10 sm:px-6 sm:pt-14">
      {/* Entry / Search Header */}
      <section className={cn("mx-auto transition-all duration-200", audit ? "max-w-none" : "max-w-2xl text-center")}>
        {!audit && (
          <>
            <p className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3.5 py-1 font-mono text-xs text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-positive" aria-hidden="true" />
              Tax-Loss Harvest &amp; Rent Reclaim · Powered by CoinGecko Analyst API
            </p>
            <h1 className="mt-5 font-serif text-4xl leading-[1.08] tracking-tight text-foreground sm:text-6xl">
              Turn dead Solana tokens into <span className="italic">real tax savings.</span>
            </h1>
            <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-muted-foreground">
              Reclaim audits your Solana wallet with live CoinGecko Analyst data, scores every
              holding on a 4-Pillar Conviction Model, monitors watch rules via Telegram, and lets
              you swap, rotate, or reclaim SOL rent before you sign.
            </p>
          </>
        )}

        <form
          onSubmit={handleFormSubmit}
          className={cn(
            "flex flex-col gap-2.5 sm:flex-row sm:items-center",
            audit ? "mb-8 justify-between rounded-2xl border border-border bg-surface p-3" : "mt-8"
          )}
        >
          <div className="relative flex-1">
            <label htmlFor="wallet-address" className="sr-only">
              Solana wallet address
            </label>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              id="wallet-address"
              type="text"
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              placeholder="Paste any Solana mainnet address (or connect wallet)..."
              autoComplete="off"
              spellCheck={false}
              className="h-11 w-full rounded-xl border border-border bg-background pl-10 pr-4 font-mono text-sm text-foreground placeholder:font-sans placeholder:text-muted-foreground/70 focus:border-border-strong focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={loading || !addressInput.trim()}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px disabled:pointer-events-none disabled:opacity-45"
            >
              {loading ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  <span>Auditing...</span>
                </>
              ) : (
                <>
                  <span>{audit ? "Re-audit" : "Audit wallet"}</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>

            {!connected && !audit && (
              <button
                type="button"
                onClick={() => setVisible(true)}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-medium text-foreground transition-colors duration-100 hover:bg-surface-subtle active:translate-y-px"
              >
                <Wallet className="h-4 w-4" />
                <span>Connect</span>
              </button>
            )}
          </div>
        </form>

        {/* Three quiet editorial pillars on initial landing */}
        {!audit && !loading && !error && (
          <div className="mt-14 grid gap-4 text-left sm:grid-cols-3">
            <div className="rounded-2xl border border-border bg-surface p-5">
              <p className="font-mono text-xs text-positive">01 · Grounded PnL &amp; AI Agent</p>
              <h2 className="mt-2 font-serif text-xl text-foreground">Every number cited</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                Realized gains, cost basis, pool depth, and live WebSocket streams pulled from CoinGecko Pro—backed by a tool-calling AI agent and 24/7 Sentinel.
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-surface p-5">
              <p className="font-mono text-xs text-warning">02 · 4-Pillar Conviction</p>
              <h2 className="mt-2 font-serif text-xl text-foreground">Never burn a winner</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                Scores global rank, volume, GitHub commits, sector move, 30-day holder divergence, and smart-money exits so active ecosystems stay protected.
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-surface p-5">
              <p className="font-mono text-xs text-foreground">03 · Atomic Execution</p>
              <h2 className="mt-2 font-serif text-xl text-foreground">Swap, reclaim &amp; export</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                Swap or rotate liquid losers via Jupiter, reclaim rent on dead accounts, sweep excess rent on kept accounts via P-Token, and export a CPA CSV receipt.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Loading Skeleton (Layout-stable) */}
      {loading && (
        <section className="mt-6 space-y-6" aria-live="polite">
          <div className="rounded-2xl border border-border bg-surface p-6">
            <div className="flex items-center gap-2.5 text-sm text-muted-foreground">
              <RefreshCw className="h-4 w-4 animate-spin text-positive" />
              <span>
                {loadingStep === 0 && "Fetching live Solana PnL & cost basis from CoinGecko Analyst API..."}
                {loadingStep === 1 && "Inspecting DEX pool liquidity & SPL token accounts on Solana RPC..."}
                {loadingStep === 2 && "Scoring 4-pillar conviction, 30-day holders & wallet insights..."}
              </span>
            </div>
            <div className="mt-5 h-9 w-2/3 animate-pulse rounded-lg bg-surface-subtle" />
            <div className="mt-6 grid gap-4 sm:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-xl bg-surface-subtle" />
              ))}
            </div>
          </div>
          <div className="space-y-2.5">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl border border-border bg-surface" />
            ))}
          </div>
        </section>
      )}

      {/* Actionable Error State — Zero Fake Fallback */}
      {error && !loading && (
        <section className="mx-auto mt-8 max-w-2xl rounded-2xl border border-destructive-border bg-destructive-soft p-6">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
            <div className="flex-1">
              <h2 className="font-serif text-2xl text-foreground">
                {error.code === "MISSING_API_KEY"
                  ? "CoinGecko Analyst API key required"
                  : "Live audit could not complete"}
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-foreground/85">{error.message}</p>
              {error.code === "MISSING_API_KEY" && (
                <div className="mt-3 rounded-xl border border-border bg-surface p-3.5 font-mono text-xs text-foreground">
                  <p className="text-muted-foreground"># .env.local</p>
                  <p className="mt-1">COINGECKO_API_KEY=CG-your-analyst-key</p>
                </div>
              )}
              <div className="mt-4 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => runAudit(addressInput)}
                  className="inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Retry live audit</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Audited Dashboard — Verdict First, Evidence Second */}
      {audit && !loading && (
        <div className="space-y-6">
          {/* Hero Verdict Card */}
          <section className="rounded-2xl border border-border bg-surface p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
                <span>Wallet {truncateAddress(audit.walletAddress, 6)}</span>
                <span>·</span>
                <span>SOL {formatUsd(audit.solPriceUsd)}</span>
                <span>·</span>
                <span>{audit.citations.length} live CoinGecko calls</span>
                {wsLive && (
                  <>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1.5 text-positive">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-positive" aria-hidden="true" />
                      Live WS (G1 + C1)
                    </span>
                  </>
                )}
              </div>
              <a
                href={`https://solscan.io/account/${audit.walletAddress}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <span>Solscan</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <h1 className="mt-4 max-w-4xl font-serif text-3xl leading-snug text-foreground sm:text-4xl">
              {audit.agentVerdict}
            </h1>

            {/* Tax-Offset Progress Bar */}
            {audit.realizedPnlUsd > 0 && (
              <div className="mt-6 rounded-xl border border-border bg-background p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    {auditedTaxYear ? `${auditedTaxYear} ` : ""}Realized Gain Offset Progress
                  </span>
                  <span className="font-mono text-muted-foreground tabular-nums">
                    <strong className="text-positive">{formatUsd(selectedMetrics.lossUsd)}</strong>{" "}
                    of {formatUsd(audit.realizedPnlUsd)} realized gains ({offsetRatioPct.toFixed(0)}%)
                  </span>
                </div>
                <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-surface-subtle">
                  <div
                    className="h-full rounded-full bg-positive transition-[width] duration-200 ease-out"
                    style={{ width: `${offsetRatioPct}%` }}
                  />
                </div>
              </div>
            )}

            {/* 4 Tabular KPI Cards */}
            <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border border-border bg-background p-4">
                <p className="text-xs text-muted-foreground">Realized Solana PnL</p>
                <p
                  className={cn(
                    "mt-1.5 font-mono text-2xl font-medium tabular-nums",
                    audit.realizedPnlUsd >= 0 ? "text-foreground" : "text-destructive"
                  )}
                >
                  {formatUsd(audit.realizedPnlUsd, { signed: true })}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">From CoinGecko Wallet PnL</p>
              </div>

              <div className="rounded-xl border border-border bg-background p-4">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-xs text-muted-foreground">Est. Tax Savings</p>
                  <div className="flex items-center gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5">
                    {[22, 24, 32, 37].map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => setTaxRatePct(rate)}
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors duration-100",
                          taxRatePct === rate
                            ? "bg-surface font-semibold text-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {rate}%
                      </button>
                    ))}
                  </div>
                </div>
                <p className="mt-1.5 font-mono text-2xl font-medium text-positive tabular-nums">
                  {formatUsd(selectedMetrics.estTaxSavingsUsd)}
                </p>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                  Offset {formatUsd(selectedMetrics.lossUsd)} ({selectedItems.length} picked)
                </p>
              </div>

              <div className="rounded-xl border border-border bg-background p-4">
                <p className="text-xs text-muted-foreground">SOL Rent Reclaimed</p>
                <p className="mt-1.5 font-mono text-2xl font-medium text-positive tabular-nums">
                  {formatSol(selectedMetrics.rentSol)}
                </p>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                  ≈ {formatUsd(selectedMetrics.rentSol * audit.solPriceUsd)}
                </p>
              </div>

              <div className="rounded-xl border border-border bg-background p-4">
                <p className="text-xs text-muted-foreground">Protected Assets</p>
                <p className="mt-1.5 font-mono text-2xl font-medium text-warning tabular-nums">
                  {audit.bucketCounts.do_not_burn}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">High-conviction &amp; collectibles</p>
              </div>
            </div>
          </section>

          {/* Compact Solana Reduced-Rent Non-Destructive Sweep Bar */}
          {audit.excessRentAccounts.length > 0 && (
            <section className="rounded-2xl border border-positive-border bg-positive-soft/40 px-5 py-4">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-medium tracking-wider text-positive uppercase">
                      Kept Accounts · Excess Rent Sweep
                    </span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      ({audit.excessRentAccounts
                        .slice(0, 3)
                        .map((a) => a.symbol)
                        .join(", ")}
                      {audit.excessRentAccounts.length > 3
                        ? `, +${audit.excessRentAccounts.length - 3} more`
                        : ""}
                      )
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-foreground">
                    Keep the active holdings CoinGecko protected and still sweep{" "}
                    <strong className="font-mono text-positive tabular-nums">
                      {formatSol(audit.totalExcessRentSol)}
                    </strong>{" "}
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      (≈ {formatUsd(audit.totalExcessRentUsd)} live via CoinGecko)
                    </span>{" "}
                    above Solana&apos;s{" "}
                    <span className="font-mono text-xs">{formatSol(audit.currentRentFloorSol)}</span>{" "}
                    rent floor via P-Token <code className="font-mono text-xs">WithdrawExcessLamports</code>.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={sweepingRent}
                  onClick={handleSweepExcessRent}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px disabled:opacity-50"
                >
                  {sweepingRent ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Sweeping...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      <span>Sweep Excess SOL</span>
                    </>
                  )}
                </button>
              </div>

              {sweepError && <p className="mt-2.5 text-xs text-destructive">{sweepError}</p>}

              {sweepResult && (
                <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-positive-border pt-2.5 text-xs text-positive">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Reclaimed {formatSol(sweepResult.reclaimedSol)} across {sweepResult.count} kept accounts
                  </span>
                  {sweepResult.sigs.map((sig) => (
                    <a
                      key={sig}
                      href={`https://solscan.io/tx/${sig}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono underline underline-offset-2"
                    >
                      <span>{sig.slice(0, 8)}...</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Primary Mercury-Style Workspace Navigation */}
          <nav
            aria-label="Workspace views"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3"
          >
            <div className="flex items-center gap-1.5" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === "positions"}
                onClick={() => setWorkspaceTab("positions")}
                className={cn(
                  "inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-medium transition-colors duration-100 active:translate-y-px",
                  workspaceTab === "positions"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-surface hover:text-foreground"
                )}
              >
                <Layers className="h-4 w-4" />
                <span>Positions</span>
                <span className="rounded-md bg-black/10 px-1.5 py-0.5 font-mono text-[11px] tabular-nums dark:bg-white/10">
                  {audit.items.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === "agent"}
                onClick={() => setWorkspaceTab("agent")}
                className={cn(
                  "inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-medium transition-colors duration-100 active:translate-y-px",
                  workspaceTab === "agent"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-surface hover:text-foreground"
                )}
              >
                <Sparkles className="h-4 w-4" />
                <span>AI Agent</span>
                {agentTurns.length > 0 && (
                  <span className="rounded-md bg-black/10 px-1.5 py-0.5 font-mono text-[11px] tabular-nums dark:bg-white/10">
                    {agentTurns.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={workspaceTab === "sentinel"}
                onClick={() => setWorkspaceTab("sentinel")}
                className={cn(
                  "inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-medium transition-colors duration-100 active:translate-y-px",
                  workspaceTab === "sentinel"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-surface hover:text-foreground"
                )}
              >
                <Radio className="h-4 w-4" />
                <span>Sentinel &amp; Telegram</span>
                {sentinelRuleCount > 0 && (
                  <span className="rounded-md bg-black/10 px-1.5 py-0.5 font-mono text-[11px] tabular-nums dark:bg-white/10">
                    {sentinelRuleCount}
                  </span>
                )}
              </button>
            </div>

            {workspaceTab === "positions" && (
              <button
                type="button"
                onClick={() => setWorkspaceTab("agent")}
                className="hidden h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-muted-foreground transition-colors duration-100 hover:text-foreground sm:inline-flex"
              >
                <Sparkles className="h-3.5 w-3.5 text-positive" />
                <span>Ask AI Agent to optimize batch</span>
              </button>
            )}
          </nav>

          {/* TAB 2: Dedicated Multi-Turn Grounded AI Agent Workspace */}
          {workspaceTab === "agent" && (
            <section className="rounded-2xl border border-border bg-surface p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-serif text-2xl text-foreground">
                    Reclaim AI Agent
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Live CoinGecko tool-calling loop — every price, rank, liquidity, and tax offset is verified via tool calls.
                  </p>
                </div>
                {agentTurns.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAgentTurns([]);
                      setAgentHistory([]);
                    }}
                    className="h-9 rounded-lg border border-border bg-background px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Clear thread
                  </button>
                )}
              </div>

              {/* Conversation Thread */}
              {agentTurns.length > 0 && (
                <div className="mt-5 space-y-4">
                  {agentTurns.map((turn) => (
                    <div key={turn.id} className="space-y-2.5">
                      <div className="ml-auto max-w-2xl rounded-2xl border border-border bg-surface-subtle px-4 py-3 text-sm text-foreground">
                        {turn.userMessage}
                      </div>

                      <div className="space-y-3 rounded-2xl border border-positive-border bg-positive-soft/40 p-4">
                        {turn.response.toolTrace.length > 0 && (
                          <div className="space-y-1.5 border-b border-positive-border/60 pb-3">
                            <p className="inline-flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                              <Terminal className="h-3 w-3" />
                              <span>Grounded Tool Trace ({turn.response.toolTrace.length})</span>
                            </p>
                            <div className="space-y-1">
                              {turn.response.toolTrace.map((step, idx) => (
                                <div
                                  key={`${step.tool}-${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface/85 px-2.5 py-1.5 font-mono text-[11px]"
                                >
                                  <span className="inline-flex items-center gap-1.5 text-foreground">
                                    <CheckCircle2 className="h-3 w-3 text-positive" />
                                    <strong>{step.tool}</strong>
                                    <span className="text-muted-foreground">
                                      → {step.resultSummary}
                                    </span>
                                  </span>
                                  <span className="text-[10px] text-muted-foreground tabular-nums">
                                    {step.durationMs}ms
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">
                          {turn.response.reply}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAgentGoal(goalInput);
                }}
                className="mt-5 flex flex-col gap-2.5 sm:flex-row"
              >
                <label htmlFor="agent-goal" className="sr-only">
                  Ask the Reclaim AI agent
                </label>
                <input
                  id="agent-goal"
                  type="text"
                  disabled={agentLoading}
                  value={goalInput}
                  onChange={(e) => setGoalInput(e.target.value)}
                  placeholder='Ask e.g. "Deep-research wNEAR", "Offset $3,000 excluding ZEC", or "Watch wNEAR liquidity below $500k"'
                  className="h-11 flex-1 rounded-xl border border-border bg-background px-4 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-border-strong focus:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={agentLoading || !goalInput.trim()}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px disabled:opacity-40"
                >
                  {agentLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Reasoning...</span>
                    </>
                  ) : (
                    <span>Ask Agent</span>
                  )}
                </button>
              </form>

              <div className="mt-3 flex flex-wrap gap-2">
                {AGENT_SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={agentLoading}
                    onClick={() => handleAgentGoal(s)}
                    className="h-8 rounded-full border border-border bg-surface-subtle px-3 text-xs text-muted-foreground transition-colors duration-100 hover:border-border-strong hover:text-foreground disabled:opacity-40"
                  >
                    {s}
                  </button>
                ))}
              </div>

              {agentError && (
                <div className="mt-4 rounded-xl border border-destructive-border bg-destructive-soft px-4 py-3 text-xs text-destructive">
                  {agentError}
                </div>
              )}
            </section>
          )}

          {/* TAB 3: Autonomous Sentinel (kept mounted with CSS hidden so Auto-Watch heartbeat stays alive across tabs) */}
          <div className={workspaceTab === "sentinel" ? "block" : "hidden"}>
            <SentinelPanel
              walletAddress={audit.walletAddress}
              items={audit.items}
              refreshKey={sentinelRefreshKey}
              onRuleCountChange={setSentinelRuleCount}
              onStageMints={(mints) => {
                setSelectedMints(new Set(mints));
                setPreflightOpen(true);
              }}
            />
          </div>

          {/* TAB 1: 3-Bucket Positions Ledger (7 Breathing Columns) */}
          {workspaceTab === "positions" && (
          <section className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Token buckets">
                {(
                  [
                    { id: "all", label: `All (${audit.items.length})` },
                    { id: "swap_harvest", label: `Swap & Harvest (${audit.bucketCounts.swap_harvest})` },
                    { id: "burn_reclaim", label: `Burn & Reclaim (${audit.bucketCounts.burn_reclaim})` },
                    { id: "do_not_burn", label: `Protected (${audit.bucketCounts.do_not_burn})` },
                  ] as Array<{ id: FilterTab; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors duration-100",
                      activeTab === tab.id
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {audit.items.length > 0 && (
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <label htmlFor="ledger-search" className="sr-only">
                      Filter tokens
                    </label>
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                      id="ledger-search"
                      type="text"
                      value={tableSearch}
                      onChange={(e) => {
                        setTableSearch(e.target.value);
                        setVisibleCount(40);
                      }}
                      placeholder="Filter token..."
                      className="h-9 w-40 rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-border-strong focus:outline-none sm:w-48"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const eligible = audit.items
                        .filter((i) => i.bucket !== "do_not_burn")
                        .map((i) => i.mint);
                      const allSelected = eligible.every((m) => selectedMints.has(m));
                      setSelectedMints(allSelected ? new Set() : new Set(eligible));
                    }}
                    className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Toggle all eligible
                  </button>
                </div>
              )}
            </div>

            {filteredItems.length === 0 ? (
              <div className="px-6 py-14 text-center">
                <p className="font-serif text-2xl text-foreground">No positions in this bucket</p>
                <p className="mt-1.5 text-sm text-muted-foreground">
                  {audit.items.length === 0
                    ? "This Solana wallet has no underwater or dead SPL token accounts to harvest."
                    : "Switch tabs above to inspect other classified positions."}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                      <th className="w-12 py-3 pl-5 pr-2">Pick</th>
                      <th className="px-3 py-3">Token</th>
                      <th className="px-3 py-3">Verdict</th>
                      <th className="px-3 py-3 text-right">Unrealized PnL</th>
                      <th className="px-3 py-3 text-right">Liquidity &amp; 30d</th>
                      <th className="px-3 py-3 text-right">SOL Rent</th>
                      <th className="py-3 pl-3 pr-5 text-right">Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {visibleItems.map((item) => {
                      const isSelected = selectedMints.has(item.mint);
                      return (
                        <tr
                          key={item.mint}
                          className={cn(
                            "transition-colors duration-100 hover:bg-surface-subtle/70",
                            isSelected && "bg-positive-soft/35"
                          )}
                        >
                          <td className="py-3.5 pl-5 pr-2">
                            <button
                              type="button"
                              role="checkbox"
                              disabled={item.isPossibleNft}
                              aria-checked={isSelected}
                              aria-label={
                                item.isPossibleNft
                                  ? `${item.symbol} is a possible NFT and shielded from batch harvest`
                                  : `Select ${item.symbol} for harvest`
                              }
                              title={
                                item.isPossibleNft
                                  ? "Possible SPL NFT — shielded from accidental batch burn"
                                  : undefined
                              }
                              onClick={() => toggleMint(item.mint)}
                              className={cn(
                                "flex h-5 w-5 items-center justify-center rounded-md border transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-35",
                                isSelected
                                  ? "border-positive bg-positive text-white"
                                  : "border-border-strong bg-background hover:border-foreground"
                              )}
                            >
                              {isSelected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                            </button>
                          </td>

                          <td className="px-3 py-3.5">
                            <div className="flex items-center gap-2.5">
                              {item.imageUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={item.imageUrl}
                                  alt={item.symbol}
                                  className="h-7 w-7 rounded-full border border-border object-cover"
                                />
                              ) : (
                                <div className="flex h-7 w-7 items-center justify-center rounded-full border border-border bg-surface-subtle font-mono text-[10px] font-medium text-muted-foreground">
                                  {item.symbol.slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <div>
                                <p className="font-medium text-foreground">{item.symbol}</p>
                                <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                  {formatTokenAmount(item.balance)} · {formatUsd(item.valueUsd)}
                                </p>
                              </div>
                            </div>
                          </td>

                          <td className="px-3 py-3.5">
                            <div className="flex flex-col items-start gap-1">
                              {item.bucket === "swap_harvest" && (
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-positive-border bg-positive-soft px-2.5 py-0.5 text-xs font-medium text-positive">
                                  <ArrowRightLeft className="h-3 w-3" />
                                  Swap &amp; Harvest
                                </span>
                              )}
                              {item.bucket === "burn_reclaim" && (
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-destructive-border bg-destructive-soft px-2.5 py-0.5 text-xs font-medium text-destructive">
                                  <Flame className="h-3 w-3" />
                                  {item.balance <= 0 ? "Empty Rent" : "Burn & Reclaim"}
                                </span>
                              )}
                              {item.bucket === "do_not_burn" && (
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-warning-border bg-warning-soft px-2.5 py-0.5 text-xs font-medium text-warning">
                                  <ShieldCheck className="h-3 w-3" />
                                  {item.isPossibleNft ? "NFT Guard" : "Protected"}
                                </span>
                              )}
                              {item.balance > 0 && !item.isPossibleNft && (
                                <span className="pl-1 font-mono text-[10px] text-muted-foreground tabular-nums">
                                  Conviction {item.conviction.score}/100
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-3.5 text-right font-mono tabular-nums">
                            <div className="flex flex-col items-end">
                              <span
                                className={cn(
                                  "font-medium transition-colors duration-300",
                                  priceFlash[item.mint] === "up"
                                    ? "text-positive"
                                    : priceFlash[item.mint] === "down"
                                    ? "text-destructive"
                                    : item.unrealizedPnlUsd < 0
                                    ? "text-destructive"
                                    : "text-foreground"
                                )}
                              >
                                {formatUsd(item.unrealizedPnlUsd, { signed: true })}
                              </span>
                              {item.holdingPeriod !== "unknown" && item.balance > 0 && (
                                <span
                                  className="mt-0.5 text-[10px] text-muted-foreground"
                                  title={
                                    item.holdingPeriod === "short_term"
                                      ? `Short-term (${item.holdingDays}d) — prioritized for higher tax offset`
                                      : `Long-term (${item.holdingDays}d)`
                                  }
                                >
                                  {item.holdingPeriod === "short_term" ? "Short-term" : "Long-term"}
                                  {item.holdingDays !== null ? ` · ${item.holdingDays}d` : ""}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-3.5 text-right">
                            <div className="flex flex-col items-end gap-1">
                              <span className="font-mono text-xs text-foreground tabular-nums">
                                {formatUsd(item.poolLiquidityUsd, { compact: true })}
                              </span>
                              {item.holdersSparkline.length >= 2 && (
                                <div className="flex items-center gap-1.5">
                                  <Sparkline
                                    points={item.holdersSparkline}
                                    trendPct={item.holdersTrendPct}
                                    width={52}
                                    height={16}
                                  />
                                  <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
                                    {formatPct(item.holdersTrendPct)}
                                  </span>
                                </div>
                              )}
                            </div>
                          </td>

                          <td className="px-3 py-3.5 text-right font-mono text-xs font-medium text-positive tabular-nums">
                            {formatSol(item.reclaimableRentSol)}
                          </td>

                          <td className="py-3.5 pl-3 pr-5 text-right">
                            <button
                              type="button"
                              onClick={() => setInspectedItem(item)}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors duration-100 hover:bg-surface-subtle active:translate-y-px"
                            >
                              <Info className="h-3.5 w-3.5 text-muted-foreground" />
                              <span>Why?</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredItems.length > visibleCount && (
                  <div className="flex items-center justify-between border-t border-border bg-surface-subtle/60 px-5 py-3 text-xs text-muted-foreground">
                    <span className="font-mono tabular-nums">
                      Showing {visibleItems.length} of {filteredItems.length} positions
                    </span>
                    <button
                      type="button"
                      onClick={() => setVisibleCount((c) => c + 60)}
                      className="rounded-lg border border-border bg-surface px-3 py-1.5 font-medium text-foreground transition-colors duration-100 hover:bg-background"
                    >
                      Load more ({Math.min(60, filteredItems.length - visibleCount)})
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
          )}

          {/* Personalized "My Wallet Today" Brief (CoinGecko /insights filtered to user's holdings) */}
          {workspaceTab === "positions" && audit.dailyBrief.length > 0 && (
            <section className="rounded-2xl border border-border bg-surface p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                  <Newspaper className="h-3.5 w-3.5 text-foreground" />
                  <span>My Wallet Today · CoinGecko Insights</span>
                </div>
                <div className="flex items-center gap-3">
                  {briefNotice && (
                    <span className="text-xs text-muted-foreground">{briefNotice}</span>
                  )}
                  <button
                    type="button"
                    disabled={briefSending}
                    onClick={handleSendDailyBrief}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors duration-100 hover:bg-surface-subtle active:translate-y-px disabled:opacity-50"
                  >
                    {briefSending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5 text-positive" />
                    )}
                    <span>Send Daily Brief to Telegram</span>
                  </button>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {audit.dailyBrief.map((insight, idx) => (
                  <article
                    key={`${insight.title}-${idx}`}
                    className="rounded-xl border border-border bg-background p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-md border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[11px] font-medium text-foreground">
                        {insight.matchedSymbol}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {formatRelativeTime(insight.postedAt)}
                      </span>
                    </div>
                    <h3 className="mt-2 text-sm font-medium leading-snug text-foreground">
                      {insight.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                      {insight.description}
                    </p>
                  </article>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Sticky Bottom Action Dock */}
      {audit && selectedItems.length > 0 && (
        <div className="fixed inset-x-0 bottom-4 z-30 mx-auto max-w-4xl px-4">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-strong bg-surface/95 px-5 py-3.5 shadow-xl backdrop-blur-md">
            <div className="flex flex-wrap items-center gap-5">
              <div>
                <p className="text-[11px] text-muted-foreground">Selected batch</p>
                <p className="font-mono text-sm font-semibold text-foreground tabular-nums">
                  {selectedItems.length} {selectedItems.length === 1 ? "token" : "tokens"}
                </p>
              </div>
              <div className="h-7 w-px bg-border" aria-hidden="true" />
              <div>
                <p className="text-[11px] text-muted-foreground">Tax loss offset</p>
                <p className="font-mono text-sm font-semibold text-positive tabular-nums">
                  {formatUsd(selectedMetrics.lossUsd)}
                </p>
              </div>
              <div className="hidden h-7 w-px bg-border sm:block" aria-hidden="true" />
              <div className="hidden sm:block">
                <p className="text-[11px] text-muted-foreground">Rent reclaimed</p>
                <p className="font-mono text-sm font-semibold text-positive tabular-nums">
                  {formatSol(selectedMetrics.rentSol)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportPlanCsv}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-border bg-background px-3.5 text-xs font-medium text-foreground transition-colors duration-100 hover:bg-surface-subtle"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Plan CSV</span>
              </button>
              <button
                type="button"
                onClick={() => setPreflightOpen(true)}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px"
              >
                <span>Review &amp; Harvest</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Footer: Required CoinGecko Attribution + Tax Disclaimer */}
      <footer className="mt-16 border-t border-border pt-6 text-xs text-muted-foreground">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <p>
            Market prices, wallet PnL, pool liquidity &amp; holder analytics powered by{" "}
            <a
              href="https://www.coingecko.com/en/api"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-foreground underline underline-offset-2 hover:text-positive"
            >
              CoinGecko API
            </a>
            .
          </p>
          <p>
            Informational tool only — not tax or legal advice. Consult a qualified CPA for wash-sale and disposal rules in your jurisdiction.
          </p>
        </div>
      </footer>

      {/* Evidence & Citations Drawer */}
      <CitationDrawer item={inspectedItem} onClose={() => setInspectedItem(null)} />

      {/* Pre-Flight Review & Execution Modal */}
      {audit && (
        <PreflightModal
          open={preflightOpen}
          onClose={() => setPreflightOpen(false)}
          selectedItems={selectedItems}
          auditedWallet={audit.walletAddress}
          solPriceUsd={audit.solPriceUsd}
          onExecutionComplete={() => {
            // Re-audit live wallet after onchain disposal confirms
            runAudit(audit.walletAddress);
          }}
        />
      )}
    </main>
  );
}

