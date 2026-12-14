"use client";

import React, { useEffect, useState } from "react";
import {
  ArrowRightLeft,
  Check,
  Copy,
  ExternalLink,
  Flame,
  GitCommitHorizontal,
  Globe,
  ShieldCheck,
  X,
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
import type { TokenHarvestItem } from "@/lib/types";
import { Sparkline } from "./sparkline";

interface CitationDrawerProps {
  item: TokenHarvestItem | null;
  onClose: () => void;
}

export function CitationDrawer({ item, onClose }: CitationDrawerProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const copyMint = async () => {
    await navigator.clipboard.writeText(item.mint);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const badge =
    item.bucket === "swap_harvest"
      ? {
          label: "Swap & Harvest",
          icon: ArrowRightLeft,
          classes: "bg-positive-soft text-positive border-positive-border",
        }
      : item.bucket === "burn_reclaim"
      ? {
          label: item.balance <= 0 ? "Close Empty Account" : "Burn & Reclaim",
          icon: Flame,
          classes: "bg-destructive-soft text-destructive border-destructive-border",
        }
      : {
          label: item.isPossibleNft ? "Protected — Possible NFT" : "Protected — Hold",
          icon: ShieldCheck,
          classes: "bg-warning-soft text-warning border-warning-border",
        };

  const BadgeIcon = badge.icon;
  const f = item.fundamentals;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Evidence and citations for ${item.symbol}`}
    >
      <div className="flex-1" onClick={onClose} aria-hidden="true" />
      <aside className="flex h-full w-full max-w-xl flex-col border-l border-border bg-surface shadow-2xl">
        <div className="flex items-start justify-between border-b border-border px-6 py-5">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-serif text-2xl text-foreground">{item.symbol}</h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.classes}`}
              >
                <BadgeIcon className="h-3.5 w-3.5" />
                {badge.label}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{item.name}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
              <button
                type="button"
                onClick={copyMint}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2 py-1 transition-colors duration-100 hover:text-foreground"
                title={item.mint}
              >
                <span>{truncateAddress(item.mint, 6)}</span>
                {copied ? <Check className="h-3 w-3 text-positive" /> : <Copy className="h-3 w-3" />}
              </button>
              <a
                href={`https://solscan.io/token/${item.mint}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                <span>Solscan</span>
                <ExternalLink className="h-3 w-3" />
              </a>
              {f?.coingeckoCoinId && (
                <a
                  href={`https://www.coingecko.com/en/coins/${f.coingeckoCoinId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  <span>CoinGecko</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close evidence drawer"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-subtle text-muted-foreground transition-colors duration-100 hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Conviction & Tax-vs-Upside Tradeoff Card */}
          <section className="rounded-2xl border border-border bg-background p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                  Tax vs. Upside Verdict
                </p>
                <h3 className="mt-1 font-serif text-2xl leading-snug text-foreground">
                  {item.conviction.headline}
                </h3>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[11px] text-muted-foreground">Conviction</p>
                <p
                  className={cn(
                    "font-mono text-2xl font-semibold tabular-nums",
                    item.conviction.score >= 50
                      ? "text-warning"
                      : item.conviction.score >= 30
                      ? "text-foreground"
                      : "text-muted-foreground"
                  )}
                >
                  {item.conviction.score}
                  <span className="text-xs font-normal text-muted-foreground">/100</span>
                </p>
              </div>
            </div>
            <p className="mt-2.5 text-sm leading-relaxed text-foreground/90">
              {item.conviction.tradeoffNote}
            </p>
          </section>

          {/* 4-Pillar Score Breakdown */}
          <section>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                4-Pillar Fundamental &amp; Onchain Breakdown
              </h3>
              <span className="font-mono text-[11px] text-muted-foreground">
                Missed-upside risk:{" "}
                <strong className="text-foreground uppercase">{item.conviction.upsideRisk}</strong>
              </span>
            </div>
            <div className="mt-2.5 space-y-2.5">
              {item.conviction.pillars.map((pillar) => {
                const pct = Math.round((pillar.score / pillar.maxScore) * 100);
                return (
                  <div
                    key={pillar.label}
                    className="rounded-xl border border-border bg-background p-3"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">{pillar.label}</span>
                      <span className="font-mono text-muted-foreground tabular-nums">
                        {pillar.score}/{pillar.maxScore}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                      <div
                        className={cn(
                          "h-full rounded-full transition-[width] duration-200",
                          pct >= 60
                            ? "bg-warning"
                            : pct >= 30
                            ? "bg-foreground/70"
                            : "bg-muted-foreground/40"
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{pillar.evidence}</p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Global Ecosystem Fundamentals (from /coins/{id}) */}
          {f && (
            <section className="rounded-xl border border-border bg-surface-subtle p-4">
              <div className="flex items-center gap-2 text-xs font-medium tracking-wider text-muted-foreground uppercase">
                <Globe className="h-3.5 w-3.5" />
                <span>Global Ecosystem Profile ({f.coingeckoCoinId})</span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-3 text-xs">
                <div>
                  <p className="text-muted-foreground">Global Rank</p>
                  <p className="mt-0.5 font-mono text-sm font-medium text-foreground tabular-nums">
                    {f.marketCapRank ? `#${f.marketCapRank}` : "Unranked"}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Global 24h Vol</p>
                  <p className="mt-0.5 font-mono text-sm font-medium text-foreground tabular-nums">
                    {f.globalVolume24hUsd !== null
                      ? formatUsd(f.globalVolume24hUsd, { compact: true })
                      : "—"}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">1Y Return</p>
                  <p
                    className={cn(
                      "mt-0.5 font-mono text-sm font-medium tabular-nums",
                      (f.priceChange1yPct ?? 0) >= 0 ? "text-positive" : "text-destructive"
                    )}
                  >
                    {formatPct(f.priceChange1yPct)}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <GitCommitHorizontal className="h-3.5 w-3.5" />
                  {f.devCommits4w !== null ? `${f.devCommits4w} GitHub commits (4w)` : "Dev data n/a"}
                </span>
                {f.categories.length > 0 && (
                  <span className="truncate">{f.categories.slice(0, 2).join(" · ")}</span>
                )}
              </div>

              {item.sectorComparison && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs">
                  <span className="text-muted-foreground">
                    Sector ({item.sectorComparison.categoryName}):{" "}
                    <strong className="font-mono text-foreground tabular-nums">
                      {formatPct(item.sectorComparison.categoryChange24hPct)}
                    </strong>{" "}
                    24h
                  </span>
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium uppercase",
                      item.sectorComparison.signal === "sector_laggard"
                        ? "border-destructive-border bg-destructive-soft text-destructive"
                        : item.sectorComparison.signal === "outperforming"
                        ? "border-positive-border bg-positive-soft text-positive"
                        : "border-warning-border bg-warning-soft text-warning"
                    )}
                  >
                    {item.sectorComparison.signal === "sector_laggard"
                      ? "Sector Laggard"
                      : item.sectorComparison.signal === "outperforming"
                      ? "Outperforming Sector"
                      : "Macro Dip"}
                  </span>
                </div>
              )}
            </section>
          )}

          {/* Grounded metrics grid */}
          <section className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">Unrealized PnL</p>
              <p
                className={cn(
                  "mt-1 font-mono text-lg font-medium tabular-nums",
                  item.unrealizedPnlUsd < 0 ? "text-destructive" : "text-foreground"
                )}
              >
                {formatUsd(item.unrealizedPnlUsd, { signed: true })}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                Cost basis {formatUsd(item.costBasisUsd)}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">Current Value</p>
              <p className="mt-1 font-mono text-lg font-medium text-foreground tabular-nums">
                {formatUsd(item.valueUsd)}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                {formatTokenAmount(item.balance)} {item.symbol}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">Solana DEX Liquidity</p>
              <p className="mt-1 font-mono text-lg font-medium text-foreground tabular-nums">
                {formatUsd(item.poolLiquidityUsd, { compact: true })}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                24h vol {item.volume24hUsd !== null ? formatUsd(item.volume24hUsd, { compact: true }) : "—"}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">Reclaimable Rent</p>
              <p className="mt-1 font-mono text-lg font-medium text-positive tabular-nums">
                {formatSol(item.reclaimableRentSol)}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                ≈ {formatUsd(item.reclaimableRentUsd)}
              </p>
            </div>
          </section>

          {/* 30d Price vs. Holders Divergence */}
          <section className="rounded-xl border border-border bg-background p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                30d Price vs. Holders Divergence
              </h3>
              {item.priceTrend30dPct !== null && item.holdersTrendPct !== null && (
                <span
                  className={cn(
                    "rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium uppercase",
                    item.priceTrend30dPct < -5 && item.holdersTrendPct > 2
                      ? "border-warning-border bg-warning-soft text-warning"
                      : item.priceTrend30dPct < -5 && item.holdersTrendPct < -1
                      ? "border-destructive-border bg-destructive-soft text-destructive"
                      : "border-border bg-surface-subtle text-muted-foreground"
                  )}
                >
                  {item.priceTrend30dPct < -5 && item.holdersTrendPct > 2
                    ? "Accumulation Divergence"
                    : item.priceTrend30dPct < -5 && item.holdersTrendPct < -1
                    ? "Confirmed Decay"
                    : "Aligned"}
                </span>
              )}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-border bg-surface p-2.5">
                <p className="text-[11px] text-muted-foreground">30d Price (OHLCV)</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-medium text-foreground tabular-nums">
                    {formatPct(item.priceTrend30dPct)}
                  </span>
                  <Sparkline
                    points={item.priceSparkline30d}
                    trendPct={item.priceTrend30dPct}
                    width={78}
                    height={24}
                  />
                </div>
              </div>

              <div className="rounded-lg border border-border bg-surface p-2.5">
                <p className="text-[11px] text-muted-foreground">30d Holders</p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-medium text-foreground tabular-nums">
                    {formatPct(item.holdersTrendPct)}
                  </span>
                  <Sparkline
                    points={item.holdersSparkline}
                    trendPct={item.holdersTrendPct}
                    width={78}
                    height={24}
                  />
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
              <span>
                Buys / Sells: {item.buyCount} / {item.sellCount}
                {item.topHolderConcentrationPct !== null &&
                  ` · Top 10: ${item.topHolderConcentrationPct.toFixed(1)}%`}
              </span>
              <span>
                {item.holdingPeriod === "short_term"
                  ? `Short-Term (${item.holdingDays ?? 0}d)`
                  : item.holdingPeriod === "long_term"
                  ? `Long-Term (${item.holdingDays ?? 365}d)`
                  : `Last trade: ${formatRelativeTime(item.lastTradeAt)}`}
              </span>
            </div>
          </section>

          {/* Smart-Money Exit Signal (from CoinGecko top_traders) */}
          {item.smartMoney && (
            <section className="rounded-xl border border-border bg-background p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                  Smart-Money Exit Signal
                </h3>
                <span
                  className={cn(
                    "rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium uppercase",
                    item.smartMoney.status === "exited"
                      ? "border-destructive-border bg-destructive-soft text-destructive"
                      : item.smartMoney.status === "holding"
                      ? "border-positive-border bg-positive-soft text-positive"
                      : "border-warning-border bg-warning-soft text-warning"
                  )}
                >
                  {item.smartMoney.status === "exited"
                    ? "Top Traders Exited"
                    : item.smartMoney.status === "holding"
                    ? "Still Holding"
                    : "Mixed"}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-foreground/90">
                {item.smartMoney.summary}
              </p>
              <div className="mt-2.5 flex items-center justify-between border-t border-border pt-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                <span>Realized: {formatUsd(item.smartMoney.realizedPnlUsd, { compact: true })}</span>
                <span>Unrealized: {formatUsd(item.smartMoney.unrealizedPnlUsd, { compact: true })}</span>
              </div>
            </section>
          )}

          {/* Agent Reasoning */}
          <section>
            <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
              Detailed Reasoning
            </h3>
            <ul className="mt-2.5 space-y-2">
              {item.reasons.map((reason, idx) => (
                <li
                  key={idx}
                  className="rounded-xl border border-border bg-surface-subtle px-3.5 py-2.5 text-sm leading-relaxed text-foreground"
                >
                  {reason}
                </li>
              ))}
            </ul>
          </section>

          {/* CoinGecko Citations */}
          <section>
            <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
              CoinGecko API Citations ({item.citations.length})
            </h3>
            <div className="mt-2.5 space-y-2">
              {item.citations.map((cite, idx) => (
                <a
                  key={`${cite.endpoint}-${idx}`}
                  href={cite.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block rounded-xl border border-border bg-background p-3 transition-colors duration-100 hover:bg-surface-subtle"
                >
                  <div className="flex items-center justify-between gap-2">
                    <code className="truncate font-mono text-xs text-foreground">
                      GET {cite.endpoint}
                    </code>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{cite.summary}</p>
                  <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                    Fetched {new Date(cite.fetchedAt).toUTCString()}
                  </p>
                </a>
              ))}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
