"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  Flame,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
} from "lucide-react";
import { cn, formatPct, formatSol, formatUsd } from "@/lib/format";
import {
  USDC_MINT,
  buildBurnAndCloseTransactions,
  buildCsvContent,
  buildJupiterSwapTx,
  fetchJupiterQuote,
  triggerFileDownload,
} from "@/lib/solana-exec";
import type { DisposalReceiptRow, RotateCandidate, TokenHarvestItem } from "@/lib/types";

interface PreflightModalProps {
  open: boolean;
  onClose: () => void;
  selectedItems: TokenHarvestItem[];
  auditedWallet: string;
  solPriceUsd: number;
  onExecutionComplete: (receipts: DisposalReceiptRow[]) => void;
}

type ExecPhase = "preflight" | "ready" | "signing" | "confirming" | "confirmed" | "error";

interface SpreadCheck {
  mint: string;
  symbol: string;
  coingeckoFairUsd: number;
  jupiterOutUsd: number | null;
  spreadPct: number | null;
  warning: boolean;
  error?: string;
}

export function PreflightModal({
  open,
  onClose,
  selectedItems,
  auditedWallet,
  solPriceUsd,
  onExecutionComplete,
}: PreflightModalProps) {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const { setVisible } = useWalletModal();

  const [phase, setPhase] = useState<ExecPhase>("preflight");
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [preflightCitation, setPreflightCitation] = useState<string>("");
  const [rotateCandidates, setRotateCandidates] = useState<RotateCandidate[]>([]);
  const [selectedRotateMint, setSelectedRotateMint] = useState<string>(USDC_MINT);
  const [spreadChecks, setSpreadChecks] = useState<SpreadCheck[]>([]);
  const [spreadLoading, setSpreadLoading] = useState(false);

  const [statusNote, setStatusNote] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<DisposalReceiptRow[]>([]);

  // Liquid fungible tokens (even if manually overridden from Protected) ALWAYS route to Jupiter swap, NEVER burn.
  // Possible SPL NFTs are strictly blocked from batch burn/swap.
  const swapItems = useMemo(
    () =>
      selectedItems.filter(
        (i) =>
          !i.isPossibleNft &&
          (i.bucket === "swap_harvest" || (i.poolLiquidityUsd >= 1_000 && i.valueUsd >= 0.5))
      ),
    [selectedItems]
  );
  const burnItems = useMemo(
    () =>
      selectedItems.filter(
        (i) =>
          !i.isPossibleNft &&
          i.bucket !== "swap_harvest" &&
          !(i.poolLiquidityUsd >= 1_000 && i.valueUsd >= 0.5)
      ),
    [selectedItems]
  );

  const activeRotateTarget = useMemo(
    () => rotateCandidates.find((c) => c.mint === selectedRotateMint) ?? null,
    [rotateCandidates, selectedRotateMint]
  );

  const totalLossUsd = useMemo(
    () => selectedItems.reduce((acc, i) => acc + Math.max(0, -i.unrealizedPnlUsd), 0),
    [selectedItems]
  );
  const totalRentSol = useMemo(
    () => selectedItems.reduce((acc, i) => acc + i.reclaimableRentSol, 0),
    [selectedItems]
  );
  const totalSwapValueUsd = useMemo(
    () => swapItems.reduce((acc, i) => acc + i.valueUsd, 0),
    [swapItems]
  );

  const isSameWallet =
    connected && publicKey && publicKey.toBase58().toLowerCase() === auditedWallet.toLowerCase();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase !== "signing" && phase !== "confirming") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, phase, onClose]);

  // Step 1: Load live CoinGecko pre-flight prices + Megafilter rotation peers
  useEffect(() => {
    if (!open || selectedItems.length === 0) return;
    let cancelled = false;

    const runPreflight = async () => {
      setPhase("preflight");
      setErrorMsg(null);
      setReceipts([]);
      setSelectedRotateMint(USDC_MINT);

      try {
        const [priceRes, rotateRes] = await Promise.all([
          fetch("/api/preflight", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mints: selectedItems.map((i) => i.mint) }),
          }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
          swapItems.length > 0
            ? fetch("/api/rotate").then((r) => (r.ok ? r.json() : null)).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (!cancelled) {
          if (priceRes?.prices) {
            setLivePrices(priceRes.prices);
            setPreflightCitation(
              priceRes.citation?.endpoint ?? "/onchain/simple/networks/solana/token_price"
            );
          }
          if (rotateRes?.candidates) {
            const harvestingMints = new Set(selectedItems.map((i) => i.mint));
            setRotateCandidates(
              (rotateRes.candidates as RotateCandidate[]).filter(
                (c) => !harvestingMints.has(c.mint)
              )
            );
          }
          setPhase("ready");
        }
      } catch {
        if (!cancelled) setPhase("ready");
      }
    };

    runPreflight();
    return () => {
      cancelled = true;
    };
  }, [open, selectedItems, swapItems.length]);

  // Step 2: Live Jupiter vs. CoinGecko Spread Guard for Swap & Harvest items
  useEffect(() => {
    if (!open || swapItems.length === 0 || phase === "preflight") {
      return;
    }
    let cancelled = false;

    const verifySpreads = async () => {
      setSpreadLoading(true);
      const destDecimals = activeRotateTarget ? activeRotateTarget.decimals : 6;
      const destPriceUsd = activeRotateTarget ? activeRotateTarget.priceUsd : 1;

      const checks = await Promise.all(
        swapItems.slice(0, 5).map(async (item): Promise<SpreadCheck> => {
          const cgPrice = livePrices[item.mint] ?? item.priceUsd;
          const coingeckoFairUsd = cgPrice * item.balance;
          try {
            const quote = await fetchJupiterQuote(
              item.mint,
              item.balanceRaw,
              selectedRotateMint
            );
            const outUnits = Number(quote.outAmount) / 10 ** destDecimals;
            const jupiterOutUsd = outUnits * destPriceUsd;
            const spreadPct =
              coingeckoFairUsd > 0
                ? ((jupiterOutUsd - coingeckoFairUsd) / coingeckoFairUsd) * 100
                : null;
            const warning = spreadPct !== null && spreadPct < -3;
            return {
              mint: item.mint,
              symbol: item.symbol,
              coingeckoFairUsd,
              jupiterOutUsd,
              spreadPct,
              warning,
            };
          } catch {
            return {
              mint: item.mint,
              symbol: item.symbol,
              coingeckoFairUsd,
              jupiterOutUsd: null,
              spreadPct: null,
              warning: true,
              error: "No Jupiter route",
            };
          }
        })
      );

      if (!cancelled) {
        setSpreadChecks(checks);
        setSpreadLoading(false);
      }
    };

    verifySpreads();
    return () => {
      cancelled = true;
    };
  }, [open, phase, swapItems, livePrices, selectedRotateMint, activeRotateTarget]);

  if (!open) return null;

  const destinationLabel = activeRotateTarget ? activeRotateTarget.symbol : "USDC";
  const hasWideSpread = spreadChecks.some((s) => s.warning);

  const handleExecute = async () => {
    if (!publicKey || !connected) {
      setVisible(true);
      return;
    }

    setErrorMsg(null);
    const completedRows: DisposalReceiptRow[] = [];

    try {
      // 1. Execute Swap & Harvest (or Harvest & Rotate) positions via Jupiter
      for (let i = 0; i < swapItems.length; i++) {
        const item = swapItems[i];
        setPhase("signing");
        setStatusNote(
          `Quoting & signing Jupiter swap (${i + 1}/${swapItems.length}): ${item.symbol} → ${destinationLabel}`
        );

        const quote = await fetchJupiterQuote(item.mint, item.balanceRaw, selectedRotateMint);
        const swapTx = await buildJupiterSwapTx(quote, publicKey.toBase58());
        const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
        const sig = await sendTransaction(swapTx, connection);

        setPhase("confirming");
        setStatusNote(`Confirming ${item.symbol} → ${destinationLabel} swap on Solana Mainnet...`);
        await connection.confirmTransaction(
          { signature: sig, blockhash, lastValidBlockHeight },
          "confirmed"
        );

        const livePrice = livePrices[item.mint] ?? item.priceUsd;
        completedRows.push({
          disposedAt: new Date().toISOString(),
          mint: item.mint,
          symbol: item.symbol,
          name: item.name,
          action: "SWAP_HARVEST",
          quantity: item.balance,
          costBasisUsd: item.costBasisUsd,
          fairMarketValueUsd: livePrice * item.balance,
          realizedLossUsd: Math.max(0, -item.unrealizedPnlUsd),
          reclaimedRentSol: item.reclaimableRentSol,
          txSignature: sig,
          coingeckoCitation: preflightCitation || "/onchain/wallets/pnl",
        });
      }

      // 2. Execute Atomic SPL Burn & CloseAccount VersionedTransactions
      if (burnItems.length > 0) {
        setPhase("signing");
        setStatusNote(
          `Building atomic burn + closeAccount for ${burnItems.length} dead token accounts...`
        );
        const batches = await buildBurnAndCloseTransactions(connection, publicKey, burnItems);

        for (let t = 0; t < batches.length; t++) {
          const batch = batches[t];
          setPhase("signing");
          setStatusNote(
            `Please approve rent-reclaim transaction ${t + 1} of ${batches.length} in your wallet...`
          );
          const sig = await sendTransaction(batch.transaction, connection);

          setPhase("confirming");
          setStatusNote(`Confirming burn & rent reclaim (${t + 1}/${batches.length})...`);
          await connection.confirmTransaction(
            {
              signature: sig,
              blockhash: batch.blockhash,
              lastValidBlockHeight: batch.lastValidBlockHeight,
            },
            "confirmed"
          );

          for (const item of batch.items) {
            completedRows.push({
              disposedAt: new Date().toISOString(),
              mint: item.mint,
              symbol: item.symbol,
              name: item.name,
              action: "BURN_CLOSE",
              quantity: item.balance,
              costBasisUsd: item.costBasisUsd,
              fairMarketValueUsd: 0,
              realizedLossUsd: Math.max(0, -item.unrealizedPnlUsd),
              reclaimedRentSol: item.reclaimableRentSol,
              txSignature: sig,
              coingeckoCitation: preflightCitation || "/onchain/wallets/balances",
            });
          }
        }
      }

      setReceipts(completedRows);
      setPhase("confirmed");
      setStatusNote("All transactions confirmed on Solana Mainnet.");
      onExecutionComplete(completedRows);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Transaction failed.";
      if (
        msg.toLowerCase().includes("user rejected") ||
        msg.toLowerCase().includes("rejected the request")
      ) {
        setPhase("ready");
        setStatusNote("");
        return;
      }
      setErrorMsg(msg);
      setPhase("error");
    }
  };

  const handleDownloadCsv = () => {
    const rows: DisposalReceiptRow[] =
      receipts.length > 0
        ? receipts
        : selectedItems.map((item) => ({
            disposedAt: new Date().toISOString(),
            mint: item.mint,
            symbol: item.symbol,
            name: item.name,
            action: item.bucket === "swap_harvest" ? "SWAP_HARVEST" : "BURN_CLOSE",
            quantity: item.balance,
            costBasisUsd: item.costBasisUsd,
            fairMarketValueUsd: (livePrices[item.mint] ?? item.priceUsd) * item.balance,
            realizedLossUsd: Math.max(0, -item.unrealizedPnlUsd),
            reclaimedRentSol: item.reclaimableRentSol,
            txSignature: "PLANNED_NOT_EXECUTED",
            coingeckoCitation: preflightCitation || "/onchain/wallets/pnl",
          }));

    const csv = buildCsvContent(rows);
    const year = new Date().getUTCFullYear();
    triggerFileDownload(
      `reclaim-${year}-harvest-${auditedWallet.slice(0, 6)}.csv`,
      csv,
      "text/csv;charset=utf-8;"
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Pre-flight harvest review"
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-border px-6 py-5">
          <div>
            <p className="font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
              Pre-Flight Review · Solana Mainnet
            </p>
            <h2 className="mt-1 font-serif text-3xl text-foreground">
              {phase === "confirmed" ? "Harvest confirmed" : "Review your harvest batch"}
            </h2>
          </div>
          <button
            type="button"
            disabled={phase === "signing" || phase === "confirming"}
            onClick={onClose}
            aria-label="Close review modal"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface-subtle text-muted-foreground transition-colors duration-100 hover:text-foreground disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Summary metrics */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">Tax Loss Offset</p>
              <p className="mt-1 font-mono text-lg font-medium text-foreground tabular-nums">
                {formatUsd(totalLossUsd)}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">SOL Reclaimed</p>
              <p className="mt-1 font-mono text-lg font-medium text-positive tabular-nums">
                {formatSol(totalRentSol)}
              </p>
              <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                ≈ {formatUsd(totalRentSol * solPriceUsd)}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-background p-3.5">
              <p className="text-xs text-muted-foreground">Swap Proceeds</p>
              <p className="mt-1 font-mono text-lg font-medium text-foreground tabular-nums">
                {formatUsd(totalSwapValueUsd)}
              </p>
              <p className="font-mono text-[11px] text-muted-foreground">
                → {destinationLabel}
              </p>
            </div>
          </div>

          {/* Megafilter "Harvest & Rotate" Selector (only when swapping liquid losers) */}
          {swapItems.length > 0 && phase !== "confirmed" && (
            <div className="rounded-xl border border-border bg-background p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Sparkles className="h-3.5 w-3.5 text-positive" />
                  Harvest &amp; Rotate Destination
                </span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  CoinGecko Megafilter
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Lock proceeds into USDC, or rotate directly into a high-liquidity Solana peer to stay invested.
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedRotateMint(USDC_MINT)}
                  className={cn(
                    "rounded-lg border px-3 py-1.5 text-left text-xs transition-colors duration-100",
                    selectedRotateMint === USDC_MINT
                      ? "border-positive bg-positive-soft font-medium text-positive"
                      : "border-border bg-surface text-foreground hover:bg-surface-subtle"
                  )}
                >
                  USDC <span className="opacity-75">· Cash</span>
                </button>

                {rotateCandidates.slice(0, 4).map((cand) => (
                  <button
                    key={cand.mint}
                    type="button"
                    onClick={() => setSelectedRotateMint(cand.mint)}
                    className={cn(
                      "rounded-lg border px-3 py-1.5 text-left text-xs transition-colors duration-100",
                      selectedRotateMint === cand.mint
                        ? "border-positive bg-positive-soft font-medium text-positive"
                        : "border-border bg-surface text-foreground hover:bg-surface-subtle"
                    )}
                  >
                    <span>{cand.symbol}</span>
                    <span className="ml-1.5 font-mono text-[10px] opacity-75 tabular-nums">
                      {formatUsd(cand.poolLiquidityUsd, { compact: true })} liq ·{" "}
                      {formatPct(cand.h24PriceChangePct)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Jupiter vs. CoinGecko Spread Guard */}
          {swapItems.length > 0 && phase !== "confirmed" && (
            <div className="rounded-xl border border-border bg-background p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  Live Jupiter vs. CoinGecko Spread Guard
                </span>
                {spreadLoading ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Checking quotes...
                  </span>
                ) : hasWideSpread ? (
                  <span className="font-mono text-[10px] font-medium text-warning">
                    ⚠ Wide spread detected
                  </span>
                ) : (
                  <span className="font-mono text-[10px] font-medium text-positive">
                    ✓ Quotes within fair value
                  </span>
                )}
              </div>

              {spreadChecks.length > 0 && (
                <div className="mt-2.5 divide-y divide-border rounded-lg border border-border bg-surface">
                  {spreadChecks.map((s) => (
                    <div
                      key={s.mint}
                      className="flex items-center justify-between px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-foreground">
                        {s.symbol} → {destinationLabel}
                      </span>
                      {s.error ? (
                        <span className="font-mono text-[11px] text-destructive">{s.error}</span>
                      ) : (
                        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                          <span className="text-muted-foreground">
                            CG {formatUsd(s.coingeckoFairUsd)} vs Jup{" "}
                            {formatUsd(s.jupiterOutUsd ?? 0)}
                          </span>
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 font-medium",
                              s.warning
                                ? "bg-warning-soft text-warning"
                                : "bg-positive-soft text-positive"
                            )}
                          >
                            {formatPct(s.spreadPct)}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Plain-English breakdown */}
          <div className="space-y-2.5 rounded-xl border border-border bg-surface-subtle p-4 text-sm">
            {swapItems.length > 0 && (
              <div className="flex items-start gap-3">
                <ArrowRightLeft className="mt-0.5 h-4 w-4 shrink-0 text-positive" />
                <div>
                  <p className="font-medium text-foreground">
                    Swap {swapItems.length} liquid{" "}
                    {swapItems.length === 1 ? "position" : "positions"} to {destinationLabel}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Calls Jupiter Swap Program (1% max slippage) after live CoinGecko spread check.
                  </p>
                </div>
              </div>
            )}
            {burnItems.length > 0 && (
              <div className="flex items-start gap-3">
                <Flame className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                <div>
                  <p className="font-medium text-foreground">
                    Burn &amp; close {burnItems.length} dead SPL token{" "}
                    {burnItems.length === 1 ? "account" : "accounts"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Calls SPL Token burn + closeAccount via v0 VersionedTransaction to refund 100% of
                    locked rent directly to your wallet. Note: burning without a counterparty may be
                    treated differently from a sale in some tax jurisdictions — consult a CPA.
                  </p>
                </div>
              </div>
            )}
            <div className="flex items-center gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-positive" />
              <span>
                {phase === "preflight"
                  ? "Verifying live CoinGecko reference prices..."
                  : `Live prices verified via CoinGecko (${Object.keys(livePrices).length} mints checked).`}
              </span>
            </div>
          </div>

          {/* Read-only wallet warning */}
          {!isSameWallet && phase !== "confirmed" && (
            <div className="flex items-start gap-2.5 rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-medium">
                  {connected
                    ? "Connected wallet differs from the audited address."
                    : "You are viewing in read-only audit mode."}
                </p>
                <p className="mt-0.5 opacity-90">
                  Connect the audited Solana wallet to sign live transactions, or export the CPA
                  harvest plan CSV right now.
                </p>
              </div>
            </div>
          )}

          {/* Execution timeline */}
          {(phase === "signing" || phase === "confirming") && (
            <div className="flex items-center gap-3 rounded-xl border border-border bg-background px-4 py-3.5 text-sm">
              <Loader2 className="h-4 w-4 animate-spin text-positive" />
              <span className="text-foreground">{statusNote}</span>
            </div>
          )}

          {phase === "error" && errorMsg && (
            <div className="rounded-xl border border-destructive-border bg-destructive-soft px-4 py-3 text-xs text-destructive">
              <p className="font-medium">Execution halted</p>
              <p className="mt-1">{errorMsg}</p>
            </div>
          )}

          {phase === "confirmed" && (
            <div className="space-y-3 rounded-xl border border-positive-border bg-positive-soft p-4">
              <div className="flex items-center gap-2 text-sm font-medium text-positive">
                <CheckCircle2 className="h-4 w-4" />
                <span>{receipts.length} positions harvested &amp; logged onchain</span>
              </div>
              <div className="max-h-32 space-y-1.5 overflow-y-auto">
                {Array.from(new Set(receipts.map((r) => r.txSignature))).map((sig) => (
                  <a
                    key={sig}
                    href={`https://solscan.io/tx/${sig}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between rounded-lg bg-surface px-3 py-1.5 font-mono text-xs text-foreground hover:underline"
                  >
                    <span>
                      Tx {sig.slice(0, 12)}...{sig.slice(-8)}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-subtle px-6 py-4">
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-medium text-foreground transition-colors duration-100 hover:bg-background active:translate-y-px"
          >
            <Download className="h-4 w-4" />
            <span>{receipts.length > 0 ? "Download CPA Receipt CSV" : "Export Plan CSV"}</span>
          </button>

          {phase === "confirmed" ? (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90"
            >
              Done
            </button>
          ) : !connected ? (
            <button
              type="button"
              onClick={() => setVisible(true)}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90"
            >
              <Wallet className="h-4 w-4" />
              <span>Connect wallet to sign</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={
                !isSameWallet ||
                phase === "preflight" ||
                phase === "signing" ||
                phase === "confirming"
              }
              onClick={handleExecute}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px disabled:pointer-events-none disabled:opacity-45"
            >
              {phase === "signing" || phase === "confirming" ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{phase === "signing" ? "Waiting for wallet..." : "Confirming..."}</span>
                </>
              ) : (
                <span>Sign &amp; Execute ({selectedItems.length})</span>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
