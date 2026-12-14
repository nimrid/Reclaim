export type HoldingPeriod = "short_term" | "long_term" | "unknown";

export interface SmartMoneySignal {
  tradersAnalyzed: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  exitedCount: number;
  status: "exited" | "mixed" | "holding";
  summary: string;
}

export interface RotateCandidate {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  priceUsd: number;
  poolLiquidityUsd: number;
  volume24hUsd: number;
  h24PriceChangePct: number | null;
  dexName: string;
  poolAddress: string;
}

export type HarvestBucket = "swap_harvest" | "burn_reclaim" | "do_not_burn";

export interface Citation {
  endpoint: string;
  fetchedAt: string;
  summary: string;
  docsUrl: string;
}

export interface CoinInsightItem {
  title: string;
  description: string;
  relatedCoinIds: string[];
  postedAt: string;
  matchedSymbol: string;
}

export interface SectorComparison {
  categoryName: string;
  categoryChange24hPct: number;
  tokenChange24hPct: number | null;
  relativePct: number | null;
  signal: "macro_dip" | "sector_laggard" | "outperforming";
}

export interface FundamentalProfile {
  coingeckoCoinId: string;
  marketCapRank: number | null;
  marketCapUsd: number | null;
  globalVolume24hUsd: number | null;
  priceChange30dPct: number | null;
  priceChange1yPct: number | null;
  athChangePct: number | null;
  devCommits4w: number | null;
  devStars: number | null;
  sentimentUpPct: number | null;
  categories: string[];
}

export interface ConvictionPillar {
  label: string;
  score: number; // 0..25
  maxScore: number; // 25
  evidence: string;
}

export interface ConvictionAssessment {
  score: number; // 0..100
  tier: "high" | "moderate" | "low" | "dead";
  upsideRisk: "high" | "moderate" | "low" | "none";
  headline: string;
  tradeoffNote: string;
  pillars: ConvictionPillar[];
}

export interface TokenHarvestItem {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  imageUrl: string | null;
  coingeckoCoinId: string | null;
  tokenAccountAddress: string | null;
  tokenProgramId: string | null;
  isPossibleNft: boolean;
  balance: number;
  balanceRaw: string;
  priceUsd: number;
  valueUsd: number;
  h24PriceChangePct: number | null;
  poolLiquidityUsd: number;
  volume24hUsd: number | null;
  gtScore: number | null;
  costBasisUsd: number;
  averageBuyPriceUsd: number | null;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  buyCount: number;
  sellCount: number;
  firstBuyAt: string | null;
  lastTradeAt: string | null;
  holdingPeriod: HoldingPeriod;
  holdingDays: number | null;
  holdersTrendPct: number | null;
  holdersSparkline: number[];
  priceSparkline30d: number[];
  priceTrend30dPct: number | null;
  sectorComparison: SectorComparison | null;
  topHolderConcentrationPct: number | null;
  topTradersRealizedUsd: number | null;
  smartMoney: SmartMoneySignal | null;
  fundamentals: FundamentalProfile | null;
  conviction: ConvictionAssessment;
  reclaimableRentSol: number;
  reclaimableRentUsd: number;
  bucket: HarvestBucket;
  reasons: string[];
  citations: Citation[];
}

export interface ExcessRentAccount {
  tokenAccountAddress: string;
  mint: string;
  symbol: string;
  programId: string;
  currentLamports: number;
  rentFloorLamports: number;
  excessSol: number;
}

export interface WalletAuditResult {
  walletAddress: string;
  auditedAt: string;
  solPriceUsd: number;
  currentRentFloorSol: number;
  totalPortfolioUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalHarvestableLossUsd: number;
  totalReclaimableRentSol: number;
  totalReclaimableRentUsd: number;
  excessRentAccounts: ExcessRentAccount[];
  totalExcessRentSol: number;
  totalExcessRentUsd: number;
  recommendedBatchMints: string[];
  recommendedLossOffsetUsd: number;
  items: TokenHarvestItem[];
  bucketCounts: {
    swap_harvest: number;
    burn_reclaim: number;
    do_not_burn: number;
  };
  rpcTokenAccountsFound: number;
  dailyBrief: CoinInsightItem[];
  citations: Citation[];
  agentVerdict: string;
}

export interface ToolTraceStep {
  tool: string;
  argsSummary: string;
  resultSummary: string;
  durationMs: number;
}

export interface AgentGoalResponse {
  reply: string;
  selectedMints: string[] | null;
  projectedLossUsd: number | null;
  projectedRentSol: number | null;
  projectedSwapValueUsd: number | null;
  toolTrace: ToolTraceStep[];
  citations: Citation[];
  createdRule?: SentinelRule | null;
}

export type SentinelTriggerType =
  | "pool_liquidity_below"
  | "price_below"
  | "price_above"
  | "holders_drop_below";

export interface SentinelRule {
  id: string;
  walletAddress: string;
  mint: string;
  symbol: string;
  triggerType: SentinelTriggerType;
  threshold: number;
  action: "stage_harvest" | "alert_only";
  note: string;
  active: boolean;
  status: "watching" | "triggered";
  createdAt: string;
  lastEvaluatedAt: string | null;
  lastObservedValue: number | null;
}

export interface SentinelLogEntry {
  id: string;
  timestamp: string;
  walletAddress: string;
  ruleId: string;
  mint: string;
  symbol: string;
  verdict: "EVALUATED" | "TRIGGERED";
  observedValue: number;
  threshold: number;
  triggerType: SentinelTriggerType;
  reason: string;
  aiDiagnosis?: string;
  coingeckoEndpoint: string;
  stagedMints?: string[];
}

export interface DisposalReceiptRow {
  disposedAt: string;
  mint: string;
  symbol: string;
  name: string;
  action: "SWAP_HARVEST" | "BURN_CLOSE";
  quantity: number;
  costBasisUsd: number;
  fairMarketValueUsd: number;
  realizedLossUsd: number;
  reclaimedRentSol: number;
  txSignature: string;
  coingeckoCitation: string;
}
