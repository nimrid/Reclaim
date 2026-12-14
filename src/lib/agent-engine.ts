import { Connection, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import {
  fetchCategoriesMapSafe,
  fetchCoinFundamentalsSafe,
  fetchCoinInsightsSafe,
  fetchSolPriceUsd,
  fetchTokenHoldersChartSafe,
  fetchTokenInfoSafe,
  fetchTokenOhlcv30dSafe,
  fetchTokenTopHoldersSafe,
  fetchTokenTopTradersSafe,
  fetchWalletBalances,
  fetchWalletPnl,
  fetchWalletTrades,
  resolveCanonicalCoinId,
} from "./coingecko";
import { formatPct, formatSol, formatUsd } from "./format";
import type {
  Citation,
  CoinInsightItem,
  ConvictionAssessment,
  ConvictionPillar,
  ExcessRentAccount,
  FundamentalProfile,
  HarvestBucket,
  HoldingPeriod,
  SectorComparison,
  SmartMoneySignal,
  TokenHarvestItem,
  WalletAuditResult,
} from "./types";

const SPL_TOKEN_ACCOUNT_SIZE = 165;
const ASSUMED_TAX_RATE = 0.3; // Used only for transparent tax-vs-upside tradeoff illustration

// Stablecoins and native/wrapped SOL are never suggested for tax-loss harvesting or burning
const PROTECTED_CORE_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // WSOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
]);

const HIGH_CONVICTION_CATEGORY_KEYWORDS = [
  "layer 1",
  "layer 2",
  "smart contract",
  "privacy",
  "depin",
  "artificial intelligence",
  "defi",
  "oracle",
  "liquid staking",
  "infrastructure",
  "zero knowledge",
  "real world assets",
];

interface RpcTokenAccountInfo {
  tokenAccountAddress: string;
  programId: string;
  mint: string;
  amountRaw: string;
  uiAmount: number;
  decimals: number;
  lamports: number;
  space: number;
  rentSol: number;
}

async function fetchSolanaRpcTokenAccounts(walletAddress: string): Promise<{
  accounts: Map<string, RpcTokenAccountInfo>;
  allAccounts: RpcTokenAccountInfo[];
  rentFloor165Lamports: number;
}> {
  const accounts = new Map<string, RpcTokenAccountInfo>();
  const allAccounts: RpcTokenAccountInfo[] = [];
  let rentFloor165Lamports = 0;
  const rpcUrl =
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";

  try {
    const connection = new Connection(rpcUrl, "confirmed");
    const owner = new PublicKey(walletAddress);

    const [minRent165, legacyAccounts, token2022Accounts] = await Promise.all([
      connection.getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE).catch(() => 0),
      connection.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }),
      connection
        .getParsedTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM_ID })
        .catch(() => ({ value: [] })),
    ]);

    rentFloor165Lamports = Number(minRent165) || 0;

    const all = [
      ...legacyAccounts.value.map((a) => ({ acc: a, programId: TOKEN_PROGRAM_ID.toBase58() })),
      ...token2022Accounts.value.map((a) => ({
        acc: a,
        programId: TOKEN_2022_PROGRAM_ID.toBase58(),
      })),
    ];

    for (const { acc, programId } of all) {
      const parsed = acc.account.data?.parsed?.info;
      if (!parsed?.mint) continue;
      const mint = String(parsed.mint);
      const tokenAmount = parsed.tokenAmount;
      const lamports = Number(acc.account.lamports);
      const space = Number(acc.account.data?.space ?? SPL_TOKEN_ACCOUNT_SIZE);
      const rentSol = lamports > 0 ? lamports / 1e9 : rentFloor165Lamports / 1e9;
      const info: RpcTokenAccountInfo = {
        tokenAccountAddress: acc.pubkey.toBase58(),
        programId,
        mint,
        amountRaw: String(tokenAmount?.amount ?? "0"),
        uiAmount: Number(tokenAmount?.uiAmount ?? 0),
        decimals: Number(tokenAmount?.decimals ?? 0),
        lamports,
        space,
        rentSol,
      };
      allAccounts.push(info);
      if (!accounts.has(mint)) {
        accounts.set(mint, info);
      }
    }
  } catch {
    // RPC may rate-limit public endpoints; CoinGecko balances still drive the audit
  }

  return { accounts, allAccounts, rentFloor165Lamports };
}

function evaluateToken(params: {
  symbol: string;
  balance: number;
  isPossibleNft: boolean;
  unrealizedPnlUsd: number;
  valueUsd: number;
  poolLiquidityUsd: number;
  volume24hUsd: number | null;
  h24PriceChangePct: number | null;
  gtScore: number | null;
  holdersTrendPct: number | null;
  topHolderConcentrationPct: number | null;
  smartMoney: SmartMoneySignal | null;
  holdingPeriod: HoldingPeriod;
  holdingDays: number | null;
  reclaimableRentSol: number;
  reclaimableRentUsd: number;
  fundamentals: FundamentalProfile | null;
}): { bucket: HarvestBucket; conviction: ConvictionAssessment; reasons: string[] } {
  const f = params.fundamentals;

  // Case 1: Empty SPL Token Account (0 balance) — pure free SOL rent reclaim
  if (params.balance <= 0) {
    const conviction: ConvictionAssessment = {
      score: 0,
      tier: "dead",
      upsideRisk: "none",
      headline: "Free SOL rent — empty token account",
      tradeoffNote: `Account holds 0 ${params.symbol}. Closing it returns ${formatSol(params.reclaimableRentSol)} (${formatUsd(params.reclaimableRentUsd)}) with zero market exposure lost.`,
      pillars: [
        { label: "Ecosystem & Dev", score: 0, maxScore: 25, evidence: "Zero remaining balance in account" },
        { label: "Global Market", score: 0, maxScore: 25, evidence: "Already exited — no exposure left" },
        { label: "Onchain Traction", score: 0, maxScore: 25, evidence: "Empty SPL token account" },
        { label: "Momentum & Smart Money", score: 0, maxScore: 25, evidence: "Zero upside risk on close" },
      ],
    };
    return {
      bucket: "burn_reclaim",
      conviction,
      reasons: [
        `Empty SPL token account (0 ${params.symbol}). Closing it reclaims ${formatSol(params.reclaimableRentSol)} with zero token burn or missed upside.`,
      ],
    };
  }

  // Case 2: Possible SPL NFT / Collectible (1 unit, 0 decimals, no DEX price)
  if (params.isPossibleNft) {
    const conviction: ConvictionAssessment = {
      score: 60,
      tier: "moderate",
      upsideRisk: "moderate",
      headline: "Protected — likely SPL NFT or collectible",
      tradeoffNote: `Single-unit, 0-decimal SPL token with no fungible DEX price. Protected so you don't accidentally incinerate an NFT, membership pass, or receipt.`,
      pillars: [
        { label: "Asset Type", score: 20, maxScore: 25, evidence: "Balance = 1, Decimals = 0 (NFT signature)" },
        { label: "Global Market", score: 10, maxScore: 25, evidence: "Not priced on fungible DEX pools" },
        { label: "Onchain Traction", score: 15, maxScore: 25, evidence: "Requires manual inspection on Solscan" },
        { label: "Safety Guard", score: 15, maxScore: 25, evidence: "Auto-shielded from batch burn" },
      ],
    };
    return {
      bucket: "do_not_burn",
      conviction,
      reasons: [
        "Single-unit, 0-decimal SPL asset (likely an NFT, receipt, or collectible). Automatically protected from accidental burn.",
        "Inspect on Solscan before manually closing this account.",
      ],
    };
  }

  // Compute 4-Pillar Conviction Score (0–100) from real CoinGecko fundamentals + onchain metrics
  // Pillar 1: Ecosystem & Developer Health (0–25)
  let ecoScore = 0;
  const ecoBits: string[] = [];
  const hasCoreCategory =
    f?.categories.some((cat) =>
      HIGH_CONVICTION_CATEGORY_KEYWORDS.some((kw) => cat.toLowerCase().includes(kw))
    ) ?? false;

  if (f?.devCommits4w !== null && f?.devCommits4w !== undefined) {
    if (f.devCommits4w >= 50) {
      ecoScore += 14;
      ecoBits.push(`${f.devCommits4w} GitHub commits (4w)`);
    } else if (f.devCommits4w >= 10) {
      ecoScore += 9;
      ecoBits.push(`${f.devCommits4w} GitHub commits (4w)`);
    } else if (f.devCommits4w > 0) {
      ecoScore += 4;
      ecoBits.push(`${f.devCommits4w} GitHub commits (4w)`);
    } else {
      ecoBits.push("0 recent GitHub commits");
    }
  }
  if (hasCoreCategory && f?.categories.length) {
    ecoScore += 11;
    ecoBits.push(f.categories.slice(0, 2).join(" · "));
  } else if (f?.categories.length) {
    ecoScore += 4;
    ecoBits.push(f.categories[0]);
  } else {
    ecoBits.push("Unlisted micro-cap (no CoinGecko coin profile)");
  }
  ecoScore = Math.min(25, ecoScore);

  // Pillar 2: Global Market Standing (0–25)
  let marketScore = 0;
  const marketBits: string[] = [];
  if (f?.marketCapRank !== null && f?.marketCapRank !== undefined) {
    if (f.marketCapRank <= 50) {
      marketScore += 16;
      marketBits.push(`Global Rank #${f.marketCapRank}`);
    } else if (f.marketCapRank <= 150) {
      marketScore += 12;
      marketBits.push(`Global Rank #${f.marketCapRank}`);
    } else if (f.marketCapRank <= 400) {
      marketScore += 7;
      marketBits.push(`Global Rank #${f.marketCapRank}`);
    } else {
      marketScore += 3;
      marketBits.push(`Rank #${f.marketCapRank}`);
    }
  }
  if (f?.globalVolume24hUsd !== null && f?.globalVolume24hUsd !== undefined) {
    if (f.globalVolume24hUsd >= 50_000_000) {
      marketScore += 9;
      marketBits.push(`${formatUsd(f.globalVolume24hUsd, { compact: true })} global 24h vol`);
    } else if (f.globalVolume24hUsd >= 5_000_000) {
      marketScore += 6;
      marketBits.push(`${formatUsd(f.globalVolume24hUsd, { compact: true })} global 24h vol`);
    } else if (f.globalVolume24hUsd >= 500_000) {
      marketScore += 3;
      marketBits.push(`${formatUsd(f.globalVolume24hUsd, { compact: true })} global 24h vol`);
    }
  }
  if (marketBits.length === 0) {
    marketBits.push(
      params.poolLiquidityUsd > 0
        ? `Solana-only DEX liquidity (${formatUsd(params.poolLiquidityUsd, { compact: true })})`
        : "No active global or DEX market depth"
    );
  }
  marketScore = Math.min(25, marketScore);

  // Pillar 3: Onchain Solana Health (0–25)
  let onchainScore = 0;
  const onchainBits: string[] = [];
  if (params.poolLiquidityUsd >= 500_000) {
    onchainScore += 10;
    onchainBits.push(`${formatUsd(params.poolLiquidityUsd, { compact: true })} pool depth`);
  } else if (params.poolLiquidityUsd >= 50_000) {
    onchainScore += 6;
    onchainBits.push(`${formatUsd(params.poolLiquidityUsd, { compact: true })} pool depth`);
  } else if (params.poolLiquidityUsd >= 1_000) {
    onchainScore += 3;
    onchainBits.push(`${formatUsd(params.poolLiquidityUsd, { compact: true })} thin pool`);
  } else {
    onchainBits.push("Dead/illiquid pool (<$1k)");
  }

  if (params.holdersTrendPct !== null) {
    if (params.holdersTrendPct >= 5) {
      onchainScore += 10;
      onchainBits.push(`Holders +${params.holdersTrendPct.toFixed(1)}% (30d)`);
    } else if (params.holdersTrendPct >= 0) {
      onchainScore += 5;
      onchainBits.push(`Holders flat (${formatPct(params.holdersTrendPct)})`);
    } else {
      onchainBits.push(`Holders ${params.holdersTrendPct.toFixed(1)}% (30d)`);
    }
  }

  if (params.gtScore !== null) {
    if (params.gtScore >= 65) onchainScore += 5;
    else if (params.gtScore >= 40) onchainScore += 2;
    onchainBits.push(`GT score ${Math.round(params.gtScore)}/100`);
  }
  onchainScore = Math.min(25, onchainScore);

  // Pillar 4: Momentum & Smart-Money Signal (0–25)
  let momScore = 0;
  const momBits: string[] = [];
  if (f?.priceChange1yPct !== null && f?.priceChange1yPct !== undefined) {
    if (f.priceChange1yPct >= 40) {
      momScore += 14;
      momBits.push(`1Y ${formatPct(f.priceChange1yPct)} macro uptrend`);
    } else if (f.priceChange1yPct >= 0) {
      momScore += 8;
      momBits.push(`1Y ${formatPct(f.priceChange1yPct)}`);
    } else {
      momBits.push(`1Y ${formatPct(f.priceChange1yPct)}`);
    }
  }
  if (f?.sentimentUpPct !== null && f?.sentimentUpPct !== undefined) {
    if (f.sentimentUpPct >= 65) {
      momScore += 6;
      momBits.push(`${Math.round(f.sentimentUpPct)}% bullish CoinGecko sentiment`);
    } else {
      momBits.push(`${Math.round(f.sentimentUpPct)}% bullish sentiment`);
    }
  }
  if ((params.volume24hUsd ?? 0) >= 25_000 && (params.h24PriceChangePct ?? -999) >= 8) {
    momScore += 8;
    momBits.push(`24h rebound ${formatPct(params.h24PriceChangePct)}`);
  }
  if (params.smartMoney) {
    if (params.smartMoney.status === "holding") {
      momScore += 6;
      momBits.push("Top traders still holding");
    } else if (params.smartMoney.status === "exited") {
      momBits.push(`Smart money exited (${params.smartMoney.exitedCount}/${params.smartMoney.tradersAnalyzed})`);
    } else {
      momBits.push(
        `Top traders realized ${formatUsd(params.smartMoney.realizedPnlUsd, { compact: true })}`
      );
    }
  }
  if (momBits.length === 0) {
    momBits.push("No positive macro or smart-money momentum detected");
  }
  momScore = Math.min(25, momScore);

  const totalScore = Math.min(100, ecoScore + marketScore + onchainScore + momScore);
  const tier: ConvictionAssessment["tier"] =
    totalScore >= 55 ? "high" : totalScore >= 32 ? "moderate" : totalScore >= 12 ? "low" : "dead";

  const pillars: ConvictionPillar[] = [
    { label: "Ecosystem & Dev", score: ecoScore, maxScore: 25, evidence: ecoBits.join(" · ") },
    { label: "Global Market", score: marketScore, maxScore: 25, evidence: marketBits.join(" · ") },
    { label: "Onchain Traction", score: onchainScore, maxScore: 25, evidence: onchainBits.join(" · ") },
    { label: "Momentum & Smart Money", score: momScore, maxScore: 25, evidence: momBits.join(" · ") },
  ];

  const harvestableLoss = Math.max(0, -params.unrealizedPnlUsd);
  const estTaxSavings = harvestableLoss * ASSUMED_TAX_RATE;

  // High-conviction protection: top-150 global asset, active L1/protocol, strong 1y breakout (e.g. ZEC, wNEAR), or growing holders
  const isHighConvictionAsset =
    totalScore >= 50 ||
    (f?.marketCapRank !== null && f?.marketCapRank !== undefined && f.marketCapRank <= 150) ||
    (f?.devCommits4w !== null && f?.devCommits4w !== undefined && f.devCommits4w >= 15) ||
    (f?.priceChange1yPct !== null && f?.priceChange1yPct !== undefined && f.priceChange1yPct >= 50);

  const isReboundingOnchain =
    (params.holdersTrendPct !== null && params.holdersTrendPct >= 5) ||
    ((params.volume24hUsd ?? 0) >= 25_000 && (params.h24PriceChangePct ?? -999) >= 8);

  if (isHighConvictionAsset || isReboundingOnchain) {
    const reasons: string[] = [];
    if (f?.marketCapRank && f.marketCapRank <= 150) {
      reasons.push(
        `Top-${f.marketCapRank} global asset (${f.marketCapUsd ? formatUsd(f.marketCapUsd, { compact: true }) + " mcap" : "major market cap"}${f.globalVolume24hUsd ? `, ${formatUsd(f.globalVolume24hUsd, { compact: true })} global 24h volume` : ""}).`
      );
    }
    if (f?.devCommits4w && f.devCommits4w > 0) {
      reasons.push(
        `Active developer ecosystem (${f.devCommits4w} GitHub commits in the last 4 weeks${f.categories.length ? ` · ${f.categories[0]}` : ""}).`
      );
    }
    if (f?.priceChange1yPct !== null && f?.priceChange1yPct !== undefined && f.priceChange1yPct >= 30) {
      reasons.push(
        `Strong macro trajectory (${formatPct(f.priceChange1yPct)} over 1 year) — exiting to USDC risks missing asymmetric upside.`
      );
    }
    if (params.holdersTrendPct !== null && params.holdersTrendPct >= 5) {
      reasons.push(
        `Onchain holders grew +${params.holdersTrendPct.toFixed(1)}% over 30 days despite drawdown.`
      );
    }
    if (harvestableLoss < 1) {
      reasons.push(
        `No meaningful tax loss to harvest (${formatUsd(params.unrealizedPnlUsd)} unrealized PnL) — zero tax benefit to justify exiting.`
      );
    } else {
      reasons.push(
        `Est. tax savings (~${formatUsd(estTaxSavings)} at 30%) don't justify dropping ecosystem exposure into cash. Keep holding — or if you still want the tax loss, harvest and immediately re-enter (check local wash-sale rules).`
      );
    }

    const headline =
      harvestableLoss < 1
        ? `Hold — active ecosystem, no tax loss to harvest`
        : `Hold — upside potential outweighs ~${formatUsd(estTaxSavings)} tax benefit`;

    const tradeoffNote =
      harvestableLoss < 1
        ? `Conviction score ${totalScore}/100 with $0.00 in harvestable tax loss. Keeping ${params.symbol} preserves ecosystem upside with no tax penalty.`
        : `Harvesting realizes ${formatUsd(harvestableLoss)} in loss (~${formatUsd(estTaxSavings)} est. tax offset), but selling to USDC exits a ${totalScore}/100 conviction ecosystem. Protected by default.`;

    return {
      bucket: "do_not_burn",
      conviction: {
        score: totalScore,
        tier: tier === "dead" ? "moderate" : tier,
        upsideRisk: "high",
        headline,
        tradeoffNote,
        pillars,
      },
      reasons,
    };
  }

  // Swap & Harvest: requires BOTH real liquidity AND meaningful value/loss (don't swap $0.58 with $0 loss!)
  if (params.poolLiquidityUsd >= 1_000 && params.valueUsd >= 1 && harvestableLoss >= 2) {
    const reasons: string[] = [
      `Tax benefit (${formatUsd(harvestableLoss)} realized loss ≈ ${formatUsd(estTaxSavings)} est. tax offset) outweighs low fundamental conviction (${totalScore}/100).`,
      `Solana DEX pool depth (${formatUsd(params.poolLiquidityUsd, { compact: true })}) supports a clean Jupiter exit to USDC while recovering ${formatUsd(params.valueUsd)} + ${formatSol(params.reclaimableRentSol)} rent.`,
    ];
    if (params.holdersTrendPct !== null && params.holdersTrendPct < 0) {
      reasons.push(`30-day unique holders declined ${params.holdersTrendPct.toFixed(1)}%, showing fading retail demand.`);
    }
    if (params.topHolderConcentrationPct !== null && params.topHolderConcentrationPct > 60) {
      reasons.push(`Top 10 wallets control ${params.topHolderConcentrationPct.toFixed(1)}% of supply — elevated dump risk.`);
    }

    if (params.smartMoney && params.smartMoney.status === "exited") {
      reasons.push(params.smartMoney.summary);
    }
    if (params.holdingPeriod === "short_term" && params.holdingDays !== null) {
      reasons.push(
        `Short-term holding (${params.holdingDays}d < 1 yr) — offsets higher-taxed short-term gains first.`
      );
    }

    return {
      bucket: "swap_harvest",
      conviction: {
        score: totalScore,
        tier,
        upsideRisk: totalScore >= 32 ? "moderate" : "low",
        headline: `Harvest via Jupiter — tax offset outweighs low conviction`,
        tradeoffNote: `Realizes ${formatUsd(harvestableLoss)} loss (~${formatUsd(estTaxSavings)} est. tax savings) and recovers ${formatUsd(params.valueUsd)} in USDC with low missed-upside risk (${totalScore}/100 conviction).`,
        pillars,
      },
      reasons,
    };
  }

  // Burn & Reclaim: dust (<$1) or dead liquidity (<$1,000) with low conviction
  const reasons: string[] = [];
  if (params.poolLiquidityUsd < 1_000) {
    reasons.push(
      `Pool liquidity is dead (${formatUsd(params.poolLiquidityUsd, { compact: true })}) with low conviction (${totalScore}/100) — no viable swap market.`
    );
  } else {
    reasons.push(
      `Remaining position value (${formatUsd(params.valueUsd)}) is dust — closing the SPL account reclaims ${formatSol(params.reclaimableRentSol)} (${formatUsd(params.reclaimableRentUsd)}), more than swap value after fees.`
    );
  }
  if (harvestableLoss >= 1) {
    reasons.push(
      `Disposal locks in ${formatUsd(harvestableLoss)} in realized ${new Date().getUTCFullYear()} capital loss (~${formatUsd(estTaxSavings)} est. tax offset) with an onchain Solscan receipt.`
    );
  }
  if (params.holdersTrendPct !== null && params.holdersTrendPct <= 0) {
    reasons.push(`30-day holder count is shrinking (${params.holdersTrendPct.toFixed(1)}%), confirming no active recovery.`);
  }

  return {
    bucket: "burn_reclaim",
    conviction: {
      score: totalScore,
      tier,
      upsideRisk: "low",
      headline: `Burn & reclaim ${formatSol(params.reclaimableRentSol)} locked rent`,
      tradeoffNote: `Dust/illiquid position (${formatUsd(params.valueUsd)}) with ${totalScore}/100 conviction. Atomic SPL burn + closeAccount nets ${formatSol(params.reclaimableRentSol)} (${formatUsd(params.reclaimableRentUsd)})${harvestableLoss >= 1 ? ` and logs ${formatUsd(harvestableLoss)} tax loss` : ""}.`,
      pillars,
    },
    reasons,
  };
}

export function optimizeHarvestBatch(
  items: TokenHarvestItem[],
  options: {
    targetLossUsd: number;
    maxLiquidityUsd?: number | null;
    buckets?: HarvestBucket[];
  }
): {
  selectedMints: string[];
  projectedLossUsd: number;
  projectedRentSol: number;
  projectedSwapValueUsd: number;
} {
  const allowedBuckets = new Set<HarvestBucket>(
    options.buckets ?? ["burn_reclaim", "swap_harvest"]
  );

  const candidates = items
    .filter((item) => {
      if (!allowedBuckets.has(item.bucket)) return false;
      if (
        options.maxLiquidityUsd !== null &&
        options.maxLiquidityUsd !== undefined &&
        item.poolLiquidityUsd > options.maxLiquidityUsd
      ) {
        return false;
      }
      return true;
    })
    // Prioritize dead/lowest-conviction tokens first, then Short-Term losses before Long-Term, then largest loss
    .sort((a, b) => {
      if (a.bucket !== b.bucket) {
        return a.bucket === "burn_reclaim" ? -1 : 1;
      }
      if (a.conviction.score !== b.conviction.score) {
        return a.conviction.score - b.conviction.score;
      }
      const stA = a.holdingPeriod === "short_term" ? 0 : 1;
      const stB = b.holdingPeriod === "short_term" ? 0 : 1;
      if (stA !== stB) return stA - stB;
      return Math.abs(b.unrealizedPnlUsd) - Math.abs(a.unrealizedPnlUsd);
    });

  const selected: TokenHarvestItem[] = [];
  let runningLoss = 0;

  if (options.targetLossUsd <= 0) {
    for (const item of candidates) {
      if (item.bucket === "burn_reclaim") {
        selected.push(item);
        runningLoss += Math.max(0, -item.unrealizedPnlUsd);
      }
    }
  } else {
    for (const item of candidates) {
      const loss = Math.max(0, -item.unrealizedPnlUsd);
      if (runningLoss < options.targetLossUsd || item.bucket === "burn_reclaim") {
        selected.push(item);
        runningLoss += loss;
      }
      if (runningLoss >= options.targetLossUsd && item.bucket !== "burn_reclaim") {
        break;
      }
    }
  }

  return {
    selectedMints: selected.map((i) => i.mint),
    projectedLossUsd: selected.reduce((acc, i) => acc + Math.max(0, -i.unrealizedPnlUsd), 0),
    projectedRentSol: selected.reduce((acc, i) => acc + i.reclaimableRentSol, 0),
    projectedSwapValueUsd: selected
      .filter((i) => i.bucket === "swap_harvest")
      .reduce((acc, i) => acc + i.valueUsd, 0),
  };
}

export async function auditSolanaWallet(walletAddress: string): Promise<WalletAuditResult> {
  try {
    new PublicKey(walletAddress);
  } catch {
    throw new Error("Invalid Solana wallet address. Paste a valid base58 Solana public key.");
  }

  const [balancesRes, pnlRes, tradesRes, solPriceRes, rpcResult, categoriesRes] = await Promise.all([
    fetchWalletBalances(walletAddress),
    fetchWalletPnl(walletAddress),
    fetchWalletTrades(walletAddress).catch(() => null),
    fetchSolPriceUsd(),
    fetchSolanaRpcTokenAccounts(walletAddress),
    fetchCategoriesMapSafe(),
  ]);

  const rpcAccounts = rpcResult.accounts;
  const currentRentFloorSol = rpcResult.rentFloor165Lamports / 1e9;

  const topCitations: Citation[] = [balancesRes.citation, pnlRes.citation, solPriceRes.citation];
  if (tradesRes) topCitations.push(tradesRes.citation);
  if (categoriesRes) topCitations.push(categoriesRes.citation);

  const solPriceUsd = solPriceRes.priceUsd;
  const cgBalances = (balancesRes.data?.data?.attributes?.balances ?? []).filter(
    (b) => b.network?.toLowerCase() === "solana"
  );
  const cgPnlStats = (pnlRes.data?.data?.attributes?.token_stats ?? []).filter(
    (s) => s.network?.toLowerCase() === "solana"
  );

  const pnlByMint = new Map(cgPnlStats.map((s) => [s.address, s]));
  const lastTradeByMint = new Map<string, string>();
  const firstBuyByMint = new Map<string, string>();
  for (const trade of tradesRes?.data?.data ?? []) {
    const ts = trade.attributes?.block_timestamp;
    if (!ts) continue;
    const toAddr = trade.attributes?.to_token_address;
    const fromAddr = trade.attributes?.from_token_address;
    for (const addr of [fromAddr, toAddr]) {
      if (!addr) continue;
      const existingLast = lastTradeByMint.get(addr);
      if (!existingLast || ts > existingLast) {
        lastTradeByMint.set(addr, ts);
      }
    }
    // Earliest acquisition timestamp for Short-Term (<365d) vs Long-Term (>=365d) holding period
    if (toAddr) {
      const existingFirst = firstBuyByMint.get(toAddr);
      if (!existingFirst || ts < existingFirst) {
        firstBuyByMint.set(toAddr, ts);
      }
    }
  }

  const mintSet = new Set<string>();
  for (const b of cgBalances) {
    if (b.address && !PROTECTED_CORE_MINTS.has(b.address) && b.token_type !== "native") {
      mintSet.add(b.address);
    }
  }
  for (const [mint, rpc] of rpcAccounts.entries()) {
    if (!PROTECTED_CORE_MINTS.has(mint) && rpc.uiAmount >= 0) {
      mintSet.add(mint);
    }
  }

  const balByMint = new Map(cgBalances.map((b) => [b.address, b]));

  const prelim = Array.from(mintSet)
    .map((mint) => {
      const bal = balByMint.get(mint);
      const stat = pnlByMint.get(mint);
      const rpc = rpcAccounts.get(mint);

      const balance = Number(rpc?.uiAmount ?? bal?.balance ?? 0);
      const balanceRaw = rpc?.amountRaw ?? bal?.balance_raw ?? "0";
      const decimals = Number(bal?.decimals ?? stat?.decimals ?? rpc?.decimals ?? 6);
      const priceUsd = Number(bal?.price_usd ?? 0);
      const valueUsd = Number(bal?.value_usd ?? balance * priceUsd);
      const poolLiquidityUsd = Number(bal?.total_reserve_in_usd ?? 0);
      const h24PriceChangePct =
        bal?.h24_price_change_percentage !== null && bal?.h24_price_change_percentage !== undefined
          ? Number(bal.h24_price_change_percentage)
          : null;

      const realizedPnlUsd = Number(stat?.realized_pnl_usd ?? 0);
      const avgBuy = stat?.average_buy_price_usd ? Number(stat.average_buy_price_usd) : null;
      const totalBuyUsd = Number(stat?.total_buy_usd ?? 0);

      const costBasisUsd =
        balance <= 0
          ? 0
          : avgBuy
          ? avgBuy * balance
          : totalBuyUsd > 0
          ? totalBuyUsd
          : valueUsd;

      let unrealizedPnlUsd =
        balance <= 0
          ? 0
          : stat?.unrealized_pnl_usd !== null && stat?.unrealized_pnl_usd !== undefined
          ? Number(stat.unrealized_pnl_usd)
          : valueUsd - costBasisUsd;

      if (!Number.isFinite(unrealizedPnlUsd)) unrealizedPnlUsd = 0;

      const isPossibleNft = decimals === 0 && balance === 1 && valueUsd === 0 && !bal?.coingecko_coin_id;
      const isUnderwater = unrealizedPnlUsd < -0.25;
      const isDustOrEmptyRent = valueUsd < 1 && (rpc !== undefined || balance > 0);

      if (!isUnderwater && !isDustOrEmptyRent) return null;

      const symbol = bal?.symbol || stat?.symbol || `${mint.slice(0, 4)}..`;
      const coingeckoCoinId = resolveCanonicalCoinId(bal?.coingecko_coin_id, symbol);

      return {
        mint,
        symbol,
        name: bal?.name || stat?.name || "Unknown SPL Token",
        decimals,
        coingeckoCoinId,
        isPossibleNft,
        tokenAccountAddress: rpc?.tokenAccountAddress ?? null,
        tokenProgramId: rpc?.programId ?? null,
        balance,
        balanceRaw,
        priceUsd: Number.isFinite(priceUsd) ? priceUsd : 0,
        valueUsd: Number.isFinite(valueUsd) ? valueUsd : 0,
        h24PriceChangePct: Number.isFinite(h24PriceChangePct ?? NaN) ? h24PriceChangePct : null,
        poolLiquidityUsd: Number.isFinite(poolLiquidityUsd) ? poolLiquidityUsd : 0,
        costBasisUsd: Number.isFinite(costBasisUsd) ? costBasisUsd : 0,
        averageBuyPriceUsd: avgBuy && Number.isFinite(avgBuy) ? avgBuy : null,
        realizedPnlUsd: Number.isFinite(realizedPnlUsd) ? realizedPnlUsd : 0,
        unrealizedPnlUsd,
        buyCount: stat?.total_buy_count ?? 0,
        sellCount: stat?.total_sell_count ?? 0,
        firstBuyAt: firstBuyByMint.get(mint) ?? null,
        lastTradeAt: lastTradeByMint.get(mint) ?? null,
        reclaimableRentSol: rpc?.rentSol ?? currentRentFloorSol,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => {
      // Prioritize tokens with real unrealized losses or active DEX value first
      if (a.unrealizedPnlUsd !== b.unrealizedPnlUsd) return a.unrealizedPnlUsd - b.unrealizedPnlUsd;
      return b.valueUsd - a.valueUsd;
    });

  // Enrich top 10 non-empty, non-NFT positions with CoinGecko token info, fundamentals (/coins/{id}), holders_chart, top_holders, and top_traders
  const enrichTargets = prelim.filter((p) => p.balance > 0 && !p.isPossibleNft).slice(0, 10);
  const enrichMap = new Map<
    string,
    {
      imageUrl: string | null;
      volume24hUsd: number | null;
      poolLiquidityOverride: number | null;
      gtScore: number | null;
      holdersTrendPct: number | null;
      holdersSparkline: number[];
      priceSparkline30d: number[];
      priceTrend30dPct: number | null;
      topHolderConcentrationPct: number | null;
      smartMoney: SmartMoneySignal | null;
      fundamentals: FundamentalProfile | null;
      resolvedCoinId: string | null;
      citations: Citation[];
    }
  >();

  await Promise.all(
    enrichTargets.map(async (p) => {
      const [infoRes, holdersRes, ohlcvRes, topHoldersRes, topTradersRes] = await Promise.all([
        fetchTokenInfoSafe(p.mint),
        fetchTokenHoldersChartSafe(p.mint),
        fetchTokenOhlcv30dSafe(p.mint),
        fetchTokenTopHoldersSafe(p.mint),
        fetchTokenTopTradersSafe(p.mint),
      ]);

      const resolvedCoinId = resolveCanonicalCoinId(
        infoRes?.data?.data?.attributes?.coingecko_coin_id ?? p.coingeckoCoinId,
        p.symbol
      );

      const fundamentalsRes = resolvedCoinId
        ? await fetchCoinFundamentalsSafe(resolvedCoinId)
        : null;

      const citations: Citation[] = [];
      if (infoRes) citations.push(infoRes.citation);
      if (fundamentalsRes) citations.push(fundamentalsRes.citation);
      if (holdersRes) citations.push(holdersRes.citation);
      if (ohlcvRes) citations.push(ohlcvRes.citation);
      if (topHoldersRes) citations.push(topHoldersRes.citation);
      if (topTradersRes) citations.push(topTradersRes.citation);

      const vol = infoRes?.data?.data?.attributes?.volume_usd?.h24;
      const reserve = infoRes?.data?.data?.attributes?.total_reserve_in_usd;
      const gtScore = infoRes?.data?.data?.attributes?.gt_score;

      enrichMap.set(p.mint, {
        imageUrl: infoRes?.data?.data?.attributes?.image_url ?? null,
        volume24hUsd: vol ? Number(vol) : null,
        poolLiquidityOverride: reserve ? Number(reserve) : null,
        gtScore: typeof gtScore === "number" ? gtScore : null,
        holdersTrendPct: holdersRes?.trendPct ?? null,
        holdersSparkline: holdersRes?.sparkline ?? [],
        priceSparkline30d: ohlcvRes?.sparkline ?? [],
        priceTrend30dPct: ohlcvRes?.trendPct ?? null,
        topHolderConcentrationPct: topHoldersRes?.top10Pct ?? null,
        smartMoney: topTradersRes?.signal ?? null,
        fundamentals: fundamentalsRes?.profile ?? null,
        resolvedCoinId,
        citations,
      });
    })
  );

  const items: TokenHarvestItem[] = prelim.map((p) => {
    const extra = enrichMap.get(p.mint);
    const poolLiquidityUsd =
      p.poolLiquidityUsd > 0 ? p.poolLiquidityUsd : extra?.poolLiquidityOverride ?? 0;
    const reclaimableRentUsd = p.reclaimableRentSol * solPriceUsd;

    const holdingRef = p.firstBuyAt ?? p.lastTradeAt;
    const holdingDays = holdingRef
      ? Math.max(0, Math.floor((Date.now() - new Date(holdingRef).getTime()) / (1000 * 60 * 60 * 24)))
      : null;
    const holdingPeriod: HoldingPeriod =
      holdingDays === null ? "unknown" : holdingDays < 365 ? "short_term" : "long_term";

    const evaluated = evaluateToken({
      symbol: p.symbol,
      balance: p.balance,
      isPossibleNft: p.isPossibleNft,
      unrealizedPnlUsd: p.unrealizedPnlUsd,
      valueUsd: p.valueUsd,
      poolLiquidityUsd,
      volume24hUsd: extra?.volume24hUsd ?? null,
      h24PriceChangePct: p.h24PriceChangePct,
      gtScore: extra?.gtScore ?? null,
      holdersTrendPct: extra?.holdersTrendPct ?? null,
      topHolderConcentrationPct: extra?.topHolderConcentrationPct ?? null,
      smartMoney: extra?.smartMoney ?? null,
      holdingPeriod,
      holdingDays,
      reclaimableRentSol: p.reclaimableRentSol,
      reclaimableRentUsd,
      fundamentals: extra?.fundamentals ?? null,
    });

    // Compute Sector-Relative comparison (Macro Dip vs. Sector Laggard)
    let sectorComparison: SectorComparison | null = null;
    if (categoriesRes && extra?.fundamentals?.categories?.length) {
      for (const catName of extra.fundamentals.categories) {
        const match = categoriesRes.map.get(catName.toLowerCase());
        if (match) {
          const token24h = p.h24PriceChangePct;
          const relativePct = token24h !== null ? token24h - match.change24hPct : null;
          const signal: SectorComparison["signal"] =
            relativePct !== null && relativePct <= -5
              ? "sector_laggard"
              : relativePct !== null && relativePct >= 3
              ? "outperforming"
              : "macro_dip";
          sectorComparison = {
            categoryName: match.name,
            categoryChange24hPct: match.change24hPct,
            tokenChange24hPct: token24h,
            relativePct,
            signal,
          };
          break;
        }
      }
    }

    return {
      ...p,
      holdingPeriod,
      holdingDays,
      coingeckoCoinId: extra?.resolvedCoinId ?? p.coingeckoCoinId,
      imageUrl: extra?.imageUrl ?? null,
      poolLiquidityUsd,
      volume24hUsd: extra?.volume24hUsd ?? null,
      gtScore: extra?.gtScore ?? null,
      holdersTrendPct: extra?.holdersTrendPct ?? null,
      holdersSparkline: extra?.holdersSparkline ?? [],
      priceSparkline30d: extra?.priceSparkline30d ?? [],
      priceTrend30dPct: extra?.priceTrend30dPct ?? null,
      sectorComparison,
      topHolderConcentrationPct: extra?.topHolderConcentrationPct ?? null,
      topTradersRealizedUsd: extra?.smartMoney?.realizedPnlUsd ?? null,
      smartMoney: extra?.smartMoney ?? null,
      fundamentals: extra?.fundamentals ?? null,
      conviction: evaluated.conviction,
      reclaimableRentUsd,
      bucket: evaluated.bucket,
      reasons: evaluated.reasons,
      citations: [balancesRes.citation, pnlRes.citation, ...(extra?.citations ?? [])],
    };
  });

  const solanaPnlNetwork = pnlRes.data?.data?.attributes?.networks?.find(
    (n) => n.network?.toLowerCase() === "solana"
  );
  const realizedPnlUsd = Number(
    solanaPnlNetwork?.realized_pnl_usd ??
      pnlRes.data?.data?.attributes?.total_realized_pnl_usd ??
      0
  );
  const unrealizedPnlUsd = Number(
    solanaPnlNetwork?.unrealized_pnl_usd ??
      pnlRes.data?.data?.attributes?.total_unrealized_pnl_usd ??
      0
  );
  const solanaBalanceNetwork = balancesRes.data?.data?.attributes?.networks?.find(
    (n) => n.network?.toLowerCase() === "solana"
  );
  const totalPortfolioUsd = Number(
    solanaBalanceNetwork?.value_usd ?? balancesRes.data?.data?.attributes?.total_value_usd ?? 0
  );

  const totalHarvestableLossUsd = items
    .filter((i) => i.bucket !== "do_not_burn")
    .reduce((acc, i) => acc + Math.max(0, -i.unrealizedPnlUsd), 0);

  const totalReclaimableRentSol = items
    .filter((i) => i.bucket !== "do_not_burn")
    .reduce((acc, i) => acc + i.reclaimableRentSol, 0);

  const bucketCounts = {
    swap_harvest: items.filter((i) => i.bucket === "swap_harvest").length,
    burn_reclaim: items.filter((i) => i.bucket === "burn_reclaim").length,
    do_not_burn: items.filter((i) => i.bucket === "do_not_burn").length,
  };

  const optimal = optimizeHarvestBatch(items, {
    targetLossUsd: Math.max(0, realizedPnlUsd),
  });

  const eligibleCount = bucketCounts.swap_harvest + bucketCounts.burn_reclaim;
  const protectedHighlight = items
    .filter((i) => i.bucket === "do_not_burn" && !i.isPossibleNft)
    .slice(0, 2)
    .map((i) => i.symbol)
    .join(", ");

  const protectedClause =
    bucketCounts.do_not_burn > 0
      ? ` Protected ${bucketCounts.do_not_burn} ${bucketCounts.do_not_burn === 1 ? "asset" : "assets"}${protectedHighlight ? ` (including ${protectedHighlight})` : ""} to avoid exiting active ecosystems or collectibles.`
      : "";

  const agentVerdict =
    items.length === 0
      ? "Clean ledger — no underwater or dead SPL token accounts require harvesting right now."
      : realizedPnlUsd > 0 && totalHarvestableLossUsd > 0
      ? `You have ${formatUsd(realizedPnlUsd)} in realized Solana gains and ${formatUsd(totalHarvestableLossUsd)} in low-conviction harvestable losses across ${eligibleCount} accounts, plus ${formatSol(totalReclaimableRentSol)} in locked rent.${protectedClause}`
      : `Found ${eligibleCount} dead or empty SPL accounts holding ${formatSol(totalReclaimableRentSol)} (${formatUsd(totalReclaimableRentSol * solPriceUsd)}) in reclaimable SOL rent.${protectedClause}`;

  // Only detect excess rent when Solana RPC returned a live rent-exempt floor (> 0)
  const excessRentAccounts: ExcessRentAccount[] =
    rpcResult.rentFloor165Lamports > 0
      ? rpcResult.allAccounts
          .filter(
            (acc) =>
              acc.space === SPL_TOKEN_ACCOUNT_SIZE && acc.lamports > rpcResult.rentFloor165Lamports
          )
          .map((acc) => {
            const bal = balByMint.get(acc.mint);
            const stat = pnlByMint.get(acc.mint);
            const excessLamports = acc.lamports - rpcResult.rentFloor165Lamports;
            return {
              tokenAccountAddress: acc.tokenAccountAddress,
              mint: acc.mint,
              symbol: bal?.symbol || stat?.symbol || `${acc.mint.slice(0, 4)}..`,
              programId: acc.programId,
              currentLamports: acc.lamports,
              rentFloorLamports: rpcResult.rentFloor165Lamports,
              excessSol: excessLamports / 1e9,
            };
          })
          .filter((e) => e.excessSol >= 0.00001)
          .sort((a, b) => b.excessSol - a.excessSol)
      : [];

  const totalExcessRentSol = excessRentAccounts.reduce((acc, e) => acc + e.excessSol, 0);

  // Fetch personalized CoinGecko /insights filtered to coins actually held in this wallet (+ solana)
  const insightTargets: Array<{ coinId: string; symbol: string }> = [];
  const seenCoinIds = new Set<string>();
  for (const item of items) {
    if (item.coingeckoCoinId && item.balance > 0 && !seenCoinIds.has(item.coingeckoCoinId)) {
      seenCoinIds.add(item.coingeckoCoinId);
      insightTargets.push({ coinId: item.coingeckoCoinId, symbol: item.symbol });
      if (insightTargets.length >= 4) break;
    }
  }
  if (!seenCoinIds.has("solana")) {
    insightTargets.push({ coinId: "solana", symbol: "SOL" });
  }

  const insightResults = await Promise.all(
    insightTargets.map((t) => fetchCoinInsightsSafe(t.coinId, t.symbol, 2))
  );

  const seenTitles = new Set<string>();
  const dailyBrief: CoinInsightItem[] = [];
  for (const res of insightResults) {
    if (!res) continue;
    topCitations.push(res.citation);
    for (const entry of res.items) {
      if (seenTitles.has(entry.title)) continue;
      seenTitles.add(entry.title);
      dailyBrief.push(entry);
    }
  }
  dailyBrief.sort((a, b) => (b.postedAt > a.postedAt ? 1 : -1));

  return {
    walletAddress,
    auditedAt: new Date().toISOString(),
    solPriceUsd,
    currentRentFloorSol,
    totalPortfolioUsd,
    realizedPnlUsd,
    unrealizedPnlUsd,
    totalHarvestableLossUsd,
    totalReclaimableRentSol,
    totalReclaimableRentUsd: totalReclaimableRentSol * solPriceUsd,
    excessRentAccounts,
    totalExcessRentSol,
    totalExcessRentUsd: totalExcessRentSol * solPriceUsd,
    recommendedBatchMints: optimal.selectedMints,
    recommendedLossOffsetUsd: optimal.projectedLossUsd,
    items,
    bucketCounts,
    rpcTokenAccountsFound: rpcAccounts.size,
    dailyBrief: dailyBrief.slice(0, 4),
    citations: topCitations,
    agentVerdict,
  };
}
