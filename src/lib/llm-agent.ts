import { optimizeHarvestBatch } from "./agent-engine";
import {
  fetchCoinFundamentalsSafe,
  fetchMegafilterRotateCandidates,
  fetchTokenHoldersChartSafe,
  fetchTokenInfoSafe,
  fetchTokenTopHoldersSafe,
  fetchTokenTopTradersSafe,
  resolveCanonicalCoinId,
} from "./coingecko";
import { addSentinelRule } from "./sentinel";
import type {
  AgentGoalResponse,
  Citation,
  HarvestBucket,
  SentinelRule,
  SentinelTriggerType,
  ToolTraceStep,
  WalletAuditResult,
} from "./types";

interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "get_wallet_overview",
      description:
        "Returns the audited Solana wallet's exact realized PnL, harvestable losses, SOL rent, bucket counts, and top positions.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "deep_research_token",
      description:
        "Runs live CoinGecko Pro API research on ANY token in the wallet by symbol, name, or mint address (fetches /coins/{id} global rank, 1Y return, GitHub commits, 30d holders_chart, top_holders, and top_traders).",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Token symbol (e.g. wNEAR, BOME, ZEC), name, or Solana mint address.",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "simulate_harvest_batch",
      description:
        "Deterministically optimizes and updates the user's selected harvest batch based on exact constraints (target tax loss USD, liquidity cap, conviction cap, excluded symbols, or specific buckets).",
      parameters: {
        type: "object",
        properties: {
          target_loss_usd: {
            type: "number",
            description: "Target capital loss in USD to offset (use 0 for rent-only, or 999999999 for all eligible).",
          },
          max_liquidity_usd: {
            type: "number",
            description: "Optional maximum DEX pool liquidity in USD; tokens with deeper pools are excluded.",
          },
          max_conviction_score: {
            type: "number",
            description: "Optional max conviction score (0-100); defaults to excluding Protected assets.",
          },
          exclude_symbols: {
            type: "array",
            items: { type: "string" },
            description: "Token symbols to explicitly protect/exclude (e.g. ['wNEAR', 'ZEC']).",
          },
          buckets: {
            type: "array",
            items: { type: "string", enum: ["swap_harvest", "burn_reclaim", "do_not_burn"] },
            description: "Which buckets to include. Defaults to ['burn_reclaim', 'swap_harvest'].",
          },
        },
        required: ["target_loss_usd"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "find_rotation_peers",
      description:
        "Queries CoinGecko Onchain Megafilter for CoinGecko-verified, high-liquidity Solana tokens (e.g. cbBTC, WETH, ZEC) to rotate into after harvesting a tax loss.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "create_sentinel_rule",
      description:
        "Creates a persistent autonomous Sentinel monitoring rule that watches a token via live CoinGecko data and stages a harvest batch or alert when the threshold triggers.",
      parameters: {
        type: "object",
        properties: {
          symbol_or_mint: { type: "string", description: "Token symbol or Solana mint address in the wallet." },
          trigger_type: {
            type: "string",
            enum: ["pool_liquidity_below", "price_below", "price_above", "holders_drop_below"],
          },
          threshold: {
            type: "number",
            description: "Numeric threshold (USD for liquidity/price, percentage like -10 for holders_drop_below).",
          },
          action: {
            type: "string",
            enum: ["stage_harvest", "alert_only"],
          },
          note: { type: "string", description: "Short plain-English reason for this watch rule." },
        },
        required: ["symbol_or_mint", "trigger_type", "threshold"],
      },
    },
  },
];

const SYSTEM_PROMPT = `You are Reclaim, a calm, rigorous Solana tax-loss harvesting and portfolio agent grounded 100% in live CoinGecko Analyst API data.

NON-NEGOTIABLE RULES:
1. NEVER invent, estimate from memory, or hallucinate any price, PnL, market cap, rank, liquidity, or SOL rent number. EVERY figure in your reply must come strictly from a tool call output.
2. When the user asks about a specific token (e.g. "should I sell wNEAR?" or "is BOME dead?"), ALWAYS call deep_research_token first so you have live CoinGecko fundamentals, 30d holder trend, and smart-money top_traders data.
3. When the user states a harvest goal, constraint, or preference (e.g. "offset $3,000", "exclude NEAR", "only burn dead tokens"), ALWAYS call simulate_harvest_batch so the UI selection updates with exact deterministic math.
4. When the user asks what to buy/rotate into after harvesting, ALWAYS call find_rotation_peers (CoinGecko Megafilter).
5. When the user asks to monitor/watch a token or set an alert/trigger, ALWAYS call create_sentinel_rule.
6. Weigh Tax Benefit vs. Missed-Upside Risk honestly. Never tell a user to dump an active Top-150 L1/protocol into cash just for a small tax write-off.
7. Keep responses concise, structured, editorial, and cite the CoinGecko data points directly (e.g., "Rank #22, $3.83B mcap, +67% 1Y"). Never give formal tax advice.`;

function getLlmConfig() {
  const base = process.env.META_MODEL_API_BASE?.trim();
  const apiKey = process.env.META_MODEL_API_KEY?.trim();
  const model = process.env.META_MODEL_NAME?.trim() || "gpt-4o-mini";

  if (!base || !apiKey) {
    throw new Error(
      "META_MODEL_API_BASE and META_MODEL_API_KEY must be configured in .env for the tool-calling agent."
    );
  }
  return { base: base.replace(/\/$/, ""), apiKey, model };
}

export async function runGroundedLlmAgent(
  audit: WalletAuditResult,
  userMessage: string,
  history: Array<{ role: "user" | "assistant"; content: string }> = []
): Promise<AgentGoalResponse> {
  const { base, apiKey, model } = getLlmConfig();

  const messages: OpenAiMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history.slice(-6).map((h) => ({ role: h.role, content: h.content })),
    {
      role: "user",
      content: `Audited Solana Wallet: ${audit.walletAddress} (SOL price: $${audit.solPriceUsd.toFixed(2)}, ${audit.items.length} audited positions).\n\nUser request: ${userMessage}`,
    },
  ];

  const toolTrace: ToolTraceStep[] = [];
  const collectedCitations: Citation[] = [...audit.citations];
  let updatedBatch: {
    selectedMints: string[];
    projectedLossUsd: number;
    projectedRentSol: number;
    projectedSwapValueUsd: number;
  } | null = null;
  let createdRule: SentinelRule | null = null;

  for (let round = 0; round < 4; round++) {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        tools: TOOL_DEFINITIONS,
        tool_choice: "auto",
        temperature: 0.15,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`LLM endpoint returned HTTP ${res.status}: ${errText.slice(0, 220)}`);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: OpenAiMessage }>;
    };
    const assistantMsg = payload.choices?.[0]?.message;
    if (!assistantMsg) {
      throw new Error("LLM returned an empty response.");
    }

    messages.push(assistantMsg);

    const toolCalls = assistantMsg.tool_calls;
    if (!toolCalls || toolCalls.length === 0) {
      return {
        reply: assistantMsg.content?.trim() || "Audit complete.",
        selectedMints: updatedBatch?.selectedMints ?? null,
        projectedLossUsd: updatedBatch?.projectedLossUsd ?? null,
        projectedRentSol: updatedBatch?.projectedRentSol ?? null,
        projectedSwapValueUsd: updatedBatch?.projectedSwapValueUsd ?? null,
        toolTrace,
        citations: collectedCitations,
        createdRule,
      };
    }

    // Execute every requested tool against live CoinGecko + deterministic engine
    for (const call of toolCalls) {
      const start = Date.now();
      const fnName = call.function.name;
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        args = {};
      }

      let toolResultObj: unknown = {};
      let resultSummary = "";

      if (fnName === "get_wallet_overview") {
        toolResultObj = {
          walletAddress: audit.walletAddress,
          solPriceUsd: audit.solPriceUsd,
          realizedPnlUsd: audit.realizedPnlUsd,
          totalHarvestableLossUsd: audit.totalHarvestableLossUsd,
          totalReclaimableRentSol: audit.totalReclaimableRentSol,
          bucketCounts: audit.bucketCounts,
          topPositions: audit.items.slice(0, 15).map((i) => ({
            symbol: i.symbol,
            mint: i.mint,
            bucket: i.bucket,
            convictionScore: i.conviction.score,
            unrealizedPnlUsd: Number(i.unrealizedPnlUsd.toFixed(2)),
            valueUsd: Number(i.valueUsd.toFixed(2)),
            poolLiquidityUsd: Math.round(i.poolLiquidityUsd),
            holdingPeriod: i.holdingPeriod,
            reclaimableRentSol: i.reclaimableRentSol,
          })),
        };
        resultSummary = `${audit.items.length} positions · $${audit.totalHarvestableLossUsd.toFixed(0)} harvestable loss`;
      } else if (fnName === "deep_research_token") {
        const q = String(args.query ?? "").trim().toLowerCase().replace(/^\$/, "");
        const item = audit.items.find(
          (i) =>
            i.symbol.toLowerCase().replace(/^\$/, "") === q ||
            i.mint.toLowerCase() === q ||
            i.name.toLowerCase().includes(q)
        );

        if (!item) {
          toolResultObj = { error: `Token '${args.query}' not found in audited wallet.` };
          resultSummary = `Not found in wallet`;
        } else {
          // Run live CoinGecko deep-dive right now so even token #400 gets fresh fundamentals!
          const [infoRes, holdersRes, topHoldersRes, topTradersRes] = await Promise.all([
            fetchTokenInfoSafe(item.mint),
            fetchTokenHoldersChartSafe(item.mint),
            fetchTokenTopHoldersSafe(item.mint),
            fetchTokenTopTradersSafe(item.mint),
          ]);
          const coinId = resolveCanonicalCoinId(
            infoRes?.data?.data?.attributes?.coingecko_coin_id ?? item.coingeckoCoinId,
            item.symbol
          );
          const fundRes = coinId ? await fetchCoinFundamentalsSafe(coinId) : null;

          if (infoRes) collectedCitations.push(infoRes.citation);
          if (fundRes) collectedCitations.push(fundRes.citation);
          if (holdersRes) collectedCitations.push(holdersRes.citation);
          if (topHoldersRes) collectedCitations.push(topHoldersRes.citation);
          if (topTradersRes) collectedCitations.push(topTradersRes.citation);

          toolResultObj = {
            symbol: item.symbol,
            name: item.name,
            mint: item.mint,
            bucket: item.bucket,
            balance: item.balance,
            valueUsd: item.valueUsd,
            unrealizedPnlUsd: item.unrealizedPnlUsd,
            costBasisUsd: item.costBasisUsd,
            holdingPeriod: item.holdingPeriod,
            holdingDays: item.holdingDays,
            poolLiquidityUsd:
              Number(infoRes?.data?.data?.attributes?.total_reserve_in_usd ?? 0) ||
              item.poolLiquidityUsd,
            volume24hUsd: infoRes?.data?.data?.attributes?.volume_usd?.h24 ?? item.volume24hUsd,
            holders30dTrendPct: holdersRes?.trendPct ?? item.holdersTrendPct,
            price30dTrendPct: item.priceTrend30dPct,
            sectorComparison: item.sectorComparison,
            top10HolderPct: topHoldersRes?.top10Pct ?? item.topHolderConcentrationPct,
            smartMoney: topTradersRes?.signal ?? item.smartMoney,
            fundamentals: fundRes?.profile ?? item.fundamentals,
            recentCoinGeckoInsights: (audit.dailyBrief ?? []).filter(
              (b) =>
                b.matchedSymbol.toLowerCase() === item.symbol.toLowerCase() ||
                (coinId && b.relatedCoinIds.includes(coinId))
            ),
            conviction: item.conviction,
            reclaimableRentSol: item.reclaimableRentSol,
          };
          resultSummary = `Live CoinGecko profile for ${item.symbol} (conviction ${item.conviction.score}/100)`;
        }
      } else if (fnName === "simulate_harvest_batch") {
        const targetLoss = Number(args.target_loss_usd ?? Math.max(0, audit.realizedPnlUsd));
        const maxLiq =
          args.max_liquidity_usd !== undefined ? Number(args.max_liquidity_usd) : null;
        const maxConv =
          args.max_conviction_score !== undefined ? Number(args.max_conviction_score) : null;
        const excludeSet = new Set(
          Array.isArray(args.exclude_symbols)
            ? args.exclude_symbols.map((s) => String(s).toLowerCase().replace(/^\$/, ""))
            : []
        );
        const buckets = Array.isArray(args.buckets)
          ? (args.buckets as HarvestBucket[])
          : undefined;

        const filteredPool = audit.items.filter((i) => {
          if (excludeSet.has(i.symbol.toLowerCase().replace(/^\$/, ""))) return false;
          if (maxConv !== null && i.conviction.score > maxConv) return false;
          return true;
        });

        updatedBatch = optimizeHarvestBatch(filteredPool, {
          targetLossUsd: Number.isFinite(targetLoss) ? targetLoss : 0,
          maxLiquidityUsd: maxLiq,
          buckets,
        });

        toolResultObj = {
          selectedCount: updatedBatch.selectedMints.length,
          projectedLossUsd: Number(updatedBatch.projectedLossUsd.toFixed(2)),
          projectedRentSol: Number(updatedBatch.projectedRentSol.toFixed(4)),
          projectedRentUsd: Number((updatedBatch.projectedRentSol * audit.solPriceUsd).toFixed(2)),
          projectedSwapValueUsd: Number(updatedBatch.projectedSwapValueUsd.toFixed(2)),
          sampleSymbols: audit.items
            .filter((i) => updatedBatch!.selectedMints.includes(i.mint))
            .slice(0, 10)
            .map((i) => i.symbol),
        };
        resultSummary = `Selected ${updatedBatch.selectedMints.length} positions · $${updatedBatch.projectedLossUsd.toFixed(0)} loss · ${updatedBatch.projectedRentSol.toFixed(4)} SOL`;
      } else if (fnName === "find_rotation_peers") {
        const rot = await fetchMegafilterRotateCandidates();
        collectedCitations.push(rot.citation);
        toolResultObj = {
          source: rot.citation.endpoint,
          candidates: rot.candidates.map((c) => ({
            symbol: c.symbol,
            name: c.name,
            priceUsd: c.priceUsd,
            poolLiquidityUsd: Math.round(c.poolLiquidityUsd),
            volume24hUsd: Math.round(c.volume24hUsd),
            h24PriceChangePct: c.h24PriceChangePct,
            dex: c.dexName,
          })),
        };
        resultSummary = `${rot.candidates.length} CoinGecko Megafilter peers (${rot.candidates.map((c) => c.symbol).join(", ")})`;
      } else if (fnName === "create_sentinel_rule") {
        const q = String(args.symbol_or_mint ?? "").trim().toLowerCase().replace(/^\$/, "");
        const item = audit.items.find(
          (i) =>
            i.symbol.toLowerCase().replace(/^\$/, "") === q ||
            i.mint.toLowerCase() === q ||
            i.name.toLowerCase().includes(q)
        );
        if (!item) {
          toolResultObj = { error: `Token '${args.symbol_or_mint}' not found in wallet.` };
          resultSummary = `Token not found`;
        } else {
          createdRule = await addSentinelRule({
            walletAddress: audit.walletAddress,
            mint: item.mint,
            symbol: item.symbol,
            triggerType: (args.trigger_type as SentinelTriggerType) || "pool_liquidity_below",
            threshold: Number(args.threshold ?? 25000),
            action: (args.action as "stage_harvest" | "alert_only") || "stage_harvest",
            note: typeof args.note === "string" ? args.note : "",
          });
          toolResultObj = { created: true, rule: createdRule };
          resultSummary = `Created watch rule on ${item.symbol} (${createdRule.triggerType} ${createdRule.threshold})`;
        }
      }

      toolTrace.push({
        tool: fnName,
        argsSummary: JSON.stringify(args).slice(0, 90),
        resultSummary,
        durationMs: Date.now() - start,
      });

      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(toolResultObj),
      });
    }
  }

  return {
    reply: "Completed multi-step CoinGecko analysis.",
    selectedMints: updatedBatch?.selectedMints ?? null,
    projectedLossUsd: updatedBatch?.projectedLossUsd ?? null,
    projectedRentSol: updatedBatch?.projectedRentSol ?? null,
    projectedSwapValueUsd: updatedBatch?.projectedSwapValueUsd ?? null,
    toolTrace,
    citations: collectedCitations,
    createdRule,
  };
}

