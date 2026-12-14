import type {
  Citation,
  CoinInsightItem,
  FundamentalProfile,
  RotateCandidate,
  SmartMoneySignal,
} from "./types";

const PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3";

export class CoinGeckoError extends Error {
  status: number;
  code: "MISSING_API_KEY" | "UNAUTHORIZED" | "RATE_LIMITED" | "UPSTREAM_ERROR";

  constructor(
    message: string,
    status: number,
    code: "MISSING_API_KEY" | "UNAUTHORIZED" | "RATE_LIMITED" | "UPSTREAM_ERROR"
  ) {
    super(message);
    this.name = "CoinGeckoError";
    this.status = status;
    this.code = code;
  }
}

function getApiKey(): string {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key || key === "CG-your-pro-analyst-api-key-here") {
    throw new CoinGeckoError(
      "COINGECKO_API_KEY is not configured. Add your CoinGecko Analyst/Pro API key to .env.local and restart the dev server.",
      503,
      "MISSING_API_KEY"
    );
  }
  return key;
}

export interface CoinGeckoResponse<T> {
  data: T;
  citation: Citation;
}

async function cgFetch<T>(
  path: string,
  docsPath: string,
  summary: string
): Promise<CoinGeckoResponse<T>> {
  const apiKey = getApiKey();
  const url = `${PRO_BASE_URL}${path}`;
  const fetchedAt = new Date().toISOString();

  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "x-cg-pro-api-key": apiKey,
    },
    cache: "no-store",
  });

  if (res.status === 401 || res.status === 403) {
    const body = await res.text().catch(() => "");
    throw new CoinGeckoError(
      `CoinGecko Analyst/Pro API rejected the key (${res.status}). Ensure your key has Analyst plan access enabled. ${body.slice(0, 180)}`,
      res.status,
      "UNAUTHORIZED"
    );
  }

  if (res.status === 429) {
    throw new CoinGeckoError(
      "CoinGecko API rate limit reached. Wait a few seconds and retry.",
      429,
      "RATE_LIMITED"
    );
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new CoinGeckoError(
      `CoinGecko API returned HTTP ${res.status} on ${path}: ${body.slice(0, 200)}`,
      res.status,
      "UPSTREAM_ERROR"
    );
  }

  const json = (await res.json()) as T;
  return {
    data: json,
    citation: {
      endpoint: path,
      fetchedAt,
      summary,
      docsUrl: `https://docs.coingecko.com${docsPath}`,
    },
  };
}

// Canonical L1 / protocol mapping for bridged & wrapped Solana assets so they inherit real ecosystem fundamentals
const WRAPPED_TO_CANONICAL_COIN_ID: Record<string, string> = {
  "wrapped-near": "near",
  wnear: "near",
  near: "near",
  wbtc: "bitcoin",
  "wrapped-bitcoin": "bitcoin",
  cbbtc: "bitcoin",
  weth: "ethereum",
  "wrapped-ether": "ethereum",
  zec: "zcash",
  wzec: "zcash",
  zcash: "zcash",
  wsui: "sui",
  wsei: "sei-network",
  wlink: "chainlink",
  waave: "aave",
  wavax: "avalanche-2",
  wtao: "bittensor",
  jup: "jupiter-exchange-solana",
  jto: "jito-governance-token",
  pyth: "pyth-network",
  render: "render-token",
  rndr: "render-token",
  hnt: "helium",
  ray: "raydium",
  orca: "orca",
  drift: "drift-protocol",
  kmno: "kamino",
  grass: "grass",
};

export function resolveCanonicalCoinId(
  coingeckoCoinId: string | null | undefined,
  symbol: string | undefined
): string | null {
  const idClean = coingeckoCoinId?.trim().toLowerCase();
  if (idClean && WRAPPED_TO_CANONICAL_COIN_ID[idClean]) {
    return WRAPPED_TO_CANONICAL_COIN_ID[idClean];
  }
  const symClean = symbol?.trim().toLowerCase().replace(/^\$/, "");
  if (symClean && WRAPPED_TO_CANONICAL_COIN_ID[symClean]) {
    return WRAPPED_TO_CANONICAL_COIN_ID[symClean];
  }
  return idClean || null;
}

// Raw response types matching CoinGecko Analyst / Pro API schemas

export interface CgWalletBalanceEntry {
  network: string;
  address: string;
  token_type?: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  coingecko_coin_id?: string | null;
  balance_raw?: string;
  balance?: string | null;
  price_usd?: string | null;
  value_usd?: string | null;
  h24_price_change_percentage?: string | null;
  total_reserve_in_usd?: string | null;
}

export interface CgWalletBalancesPayload {
  data?: {
    attributes?: {
      wallet_address?: string;
      total_value_usd?: string;
      total_holdings?: number;
      networks?: Array<{
        network: string;
        value_usd: string;
        holdings: number;
      }>;
      balances?: CgWalletBalanceEntry[];
    };
  };
}

export interface CgWalletTokenStat {
  network: string;
  address: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  realized_pnl_usd?: string | null;
  unrealized_pnl_usd?: string | null;
  average_buy_price_usd?: string | null;
  average_sell_price_usd?: string | null;
  total_buy_count?: number;
  total_sell_count?: number;
  total_buy_token_amount?: string | null;
  total_sell_token_amount?: string | null;
  total_buy_usd?: string | null;
  total_sell_usd?: string | null;
}

export interface CgWalletPnlPayload {
  data?: {
    attributes?: {
      wallet_address?: string;
      total_realized_pnl_usd?: string;
      total_unrealized_pnl_usd?: string;
      total_tokens?: number;
      networks?: Array<{
        network: string;
        realized_pnl_usd: string;
        unrealized_pnl_usd: string;
        tokens: number;
      }>;
      token_stats?: CgWalletTokenStat[];
    };
  };
}

export interface CgWalletTradeEntry {
  id: string;
  attributes?: {
    pool_address?: string;
    pool_dex?: string;
    block_timestamp?: string;
    tx_hash?: string;
    kind?: string;
    from_token_address?: string;
    to_token_address?: string;
    from_token_amount?: string;
    to_token_amount?: string;
    volume_in_usd?: string;
  };
}

export interface CgWalletTradesPayload {
  data?: CgWalletTradeEntry[];
}

export interface CgTokenInfoPayload {
  data?: {
    attributes?: {
      address?: string;
      name?: string;
      symbol?: string;
      coingecko_coin_id?: string | null;
      image_url?: string | null;
      gt_score?: number | null;
      price_usd?: string | null;
      total_reserve_in_usd?: string | null;
      volume_usd?: {
        h24?: string | null;
      };
    };
  };
}

export interface CgTopHoldersPayload {
  data?: {
    attributes?: {
      holders?: Array<{
        rank?: number;
        address?: string;
        percentage?: string | null;
        value?: string | null;
      }>;
    };
  };
}

export interface CgTopTradersPayload {
  data?: {
    attributes?: {
      traders?: Array<{
        address?: string;
        realized_pnl_usd?: string | null;
        unrealized_pnl_usd?: string | null;
      }>;
    };
  };
}

export interface CgHoldersChartPayload {
  data?: {
    attributes?: {
      token_holders_list?: Array<[number | string, number | string]>;
      holders?: Array<{ timestamp?: number | string; count?: number | string; value?: number | string }>;
    };
  };
}

interface CgCoinDetailPayload {
  id?: string;
  categories?: string[];
  market_cap_rank?: number | null;
  sentiment_votes_up_percentage?: number | null;
  market_data?: {
    market_cap?: { usd?: number | null };
    total_volume?: { usd?: number | null };
    price_change_percentage_30d?: number | null;
    price_change_percentage_1y?: number | null;
    ath_change_percentage?: { usd?: number | null };
  };
  developer_data?: {
    commit_count_4_weeks?: number | null;
    stars?: number | null;
  };
}

export async function fetchWalletBalances(walletAddress: string) {
  return cgFetch<CgWalletBalancesPayload>(
    `/onchain/wallets/${encodeURIComponent(walletAddress)}/balances?networks=solana`,
    "/reference/onchain-wallets-balances",
    "Wallet token balances, USD values, and DEX pool liquidity"
  );
}

export async function fetchWalletPnl(walletAddress: string) {
  return cgFetch<CgWalletPnlPayload>(
    `/onchain/wallets/${encodeURIComponent(walletAddress)}/pnl?networks=solana`,
    "/reference/onchain-wallets-pnl",
    "Wallet realized & unrealized PnL and cost basis per token"
  );
}

export async function fetchWalletTrades(walletAddress: string) {
  return cgFetch<CgWalletTradesPayload>(
    `/onchain/networks/solana/wallets/${encodeURIComponent(walletAddress)}/trades`,
    "/reference/onchain-wallets-trades",
    "Historical Solana DEX trade timestamps and volumes"
  );
}

export async function fetchSolPriceUsd(): Promise<{ priceUsd: number; citation: Citation }> {
  const res = await cgFetch<{ solana?: { usd?: number } }>(
    "/simple/price?ids=solana&vs_currencies=usd",
    "/reference/simple-price",
    "Live SOL/USD reference price for rent valuation"
  );
  const priceUsd = Number(res.data?.solana?.usd ?? 0);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new CoinGeckoError("CoinGecko returned invalid SOL/USD price.", 502, "UPSTREAM_ERROR");
  }
  return { priceUsd, citation: res.citation };
}

export async function fetchTokenInfoSafe(
  mint: string
): Promise<CoinGeckoResponse<CgTokenInfoPayload> | null> {
  try {
    return await cgFetch<CgTokenInfoPayload>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`,
      "/reference/token-data-token-address",
      `Solana token metadata, GT score, 24h volume & pool reserve for ${mint.slice(0, 6)}...`
    );
  } catch {
    return null;
  }
}

export async function fetchCoinFundamentalsSafe(
  coinId: string
): Promise<{ profile: FundamentalProfile; citation: Citation } | null> {
  try {
    const res = await cgFetch<CgCoinDetailPayload>(
      `/coins/${encodeURIComponent(coinId)}?localization=false&tickers=false&market_data=true&community_data=true&developer_data=true&sparkline=false`,
      "/reference/coins-id",
      `Global market rank, 24h volume, 1y performance, categories & GitHub dev activity for ${coinId}`
    );

    const d = res.data;
    const profile: FundamentalProfile = {
      coingeckoCoinId: d.id || coinId,
      marketCapRank: typeof d.market_cap_rank === "number" ? d.market_cap_rank : null,
      marketCapUsd:
        typeof d.market_data?.market_cap?.usd === "number" ? d.market_data.market_cap.usd : null,
      globalVolume24hUsd:
        typeof d.market_data?.total_volume?.usd === "number"
          ? d.market_data.total_volume.usd
          : null,
      priceChange30dPct:
        typeof d.market_data?.price_change_percentage_30d === "number"
          ? d.market_data.price_change_percentage_30d
          : null,
      priceChange1yPct:
        typeof d.market_data?.price_change_percentage_1y === "number"
          ? d.market_data.price_change_percentage_1y
          : null,
      athChangePct:
        typeof d.market_data?.ath_change_percentage?.usd === "number"
          ? d.market_data.ath_change_percentage.usd
          : null,
      devCommits4w:
        typeof d.developer_data?.commit_count_4_weeks === "number"
          ? d.developer_data.commit_count_4_weeks
          : null,
      devStars:
        typeof d.developer_data?.stars === "number" ? d.developer_data.stars : null,
      sentimentUpPct:
        typeof d.sentiment_votes_up_percentage === "number"
          ? d.sentiment_votes_up_percentage
          : null,
      categories: Array.isArray(d.categories) ? d.categories.filter(Boolean).slice(0, 4) : [],
    };

    return { profile, citation: res.citation };
  } catch {
    return null;
  }
}

export async function fetchTokenHoldersChartSafe(
  mint: string
): Promise<{ sparkline: number[]; trendPct: number | null; citation: Citation } | null> {
  try {
    const res = await cgFetch<CgHoldersChartPayload>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/holders_chart?days=30`,
      "/reference/token-holders-chart-token-address",
      `30-day unique holder growth trend for ${mint.slice(0, 6)}...`
    );

    const rawList = res.data?.data?.attributes?.token_holders_list;
    const rawHolders = res.data?.data?.attributes?.holders;
    let points: number[] = [];

    if (Array.isArray(rawList) && rawList.length > 0) {
      points = rawList
        .map((pair) => Number(pair[1]))
        .filter((n) => Number.isFinite(n) && n >= 0);
    } else if (Array.isArray(rawHolders) && rawHolders.length > 0) {
      points = rawHolders
        .map((h) => Number(h.count ?? h.value))
        .filter((n) => Number.isFinite(n) && n >= 0);
    }

    let trendPct: number | null = null;
    if (points.length >= 2 && points[0] > 0) {
      trendPct = ((points[points.length - 1] - points[0]) / points[0]) * 100;
    }

    return {
      sparkline: points.slice(-24),
      trendPct,
      citation: res.citation,
    };
  } catch {
    return null;
  }
}

export async function fetchTokenTopHoldersSafe(
  mint: string
): Promise<{ top10Pct: number | null; citation: Citation } | null> {
  try {
    const res = await cgFetch<CgTopHoldersPayload>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders?holders=10`,
      "/reference/top-token-holders-token-address",
      `Top-10 holder supply concentration for ${mint.slice(0, 6)}...`
    );
    const holders = res.data?.data?.attributes?.holders ?? [];
    if (!holders.length) return null;
    const top10Pct = holders.reduce((acc, h) => acc + (Number(h.percentage) || 0), 0);
    return {
      top10Pct: Number.isFinite(top10Pct) ? Math.min(100, top10Pct) : null,
      citation: res.citation,
    };
  } catch {
    return null;
  }
}

export async function fetchTokenTopTradersSafe(
  mint: string
): Promise<{ signal: SmartMoneySignal; citation: Citation } | null> {
  try {
    const res = await cgFetch<CgTopTradersPayload>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/top_traders?traders=5`,
      "/reference/top-token-traders-token-address",
      `Top-5 profitable traders realized vs. unrealized retention for ${mint.slice(0, 6)}...`
    );
    const traders = res.data?.data?.attributes?.traders ?? [];
    if (!traders.length) return null;

    let realizedPnlUsd = 0;
    let unrealizedPnlUsd = 0;
    let exitedCount = 0;

    for (const t of traders) {
      const r = Number(t.realized_pnl_usd) || 0;
      const u = Number(t.unrealized_pnl_usd) || 0;
      realizedPnlUsd += r;
      unrealizedPnlUsd += u;
      // Consider trader effectively exited if unrealized exposure is negligible relative to realized
      if (Math.abs(u) < Math.max(250, Math.abs(r) * 0.08)) {
        exitedCount += 1;
      }
    }

    const exitRatio = exitedCount / traders.length;
    const status: SmartMoneySignal["status"] =
      exitRatio >= 0.7 ? "exited" : exitRatio <= 0.3 && unrealizedPnlUsd > 0 ? "holding" : "mixed";

    const fmtCompact = (n: number) =>
      Math.abs(n) >= 1_000_000
        ? `$${(n / 1_000_000).toFixed(2)}M`
        : Math.abs(n) >= 1_000
        ? `$${(n / 1_000).toFixed(1)}k`
        : `$${n.toFixed(0)}`;

    const summary =
      status === "exited"
        ? `${exitedCount} of top ${traders.length} profitable traders have exited (${fmtCompact(realizedPnlUsd)} realized, minimal remaining exposure).`
        : status === "holding"
        ? `Top ${traders.length} traders still hold ${fmtCompact(unrealizedPnlUsd)} in unrealized exposure (${fmtCompact(realizedPnlUsd)} realized).`
        : `Mixed smart-money positioning: ${exitedCount}/${traders.length} top traders exited (${fmtCompact(realizedPnlUsd)} realized).`;

    return {
      signal: {
        tradersAnalyzed: traders.length,
        realizedPnlUsd,
        unrealizedPnlUsd,
        exitedCount,
        status,
        summary,
      },
      citation: res.citation,
    };
  } catch {
    return null;
  }
}

interface CgMegafilterPayload {
  data?: Array<{
    id?: string;
    attributes?: {
      address?: string;
      name?: string;
      base_token_price_usd?: string | null;
      reserve_in_usd?: string | null;
      volume_usd?: { h24?: string | null };
      price_change_percentage?: { h24?: string | null };
    };
    relationships?: {
      base_token?: { data?: { id?: string } };
      dex?: { data?: { id?: string } };
    };
  }>;
  included?: Array<{
    id?: string;
    type?: string;
    attributes?: {
      address?: string;
      name?: string;
      symbol?: string;
      decimals?: number;
      coingecko_coin_id?: string | null;
    };
  }>;
}

const ROTATE_EXCLUDED_MINTS = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
]);

export async function fetchMegafilterRotateCandidates(): Promise<{
  candidates: RotateCandidate[];
  citation: Citation;
}> {
  const res = await cgFetch<CgMegafilterPayload>(
    "/onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&reserve_in_usd_min=500000&h24_volume_usd_min=100000&include=base_token,dex&page=1",
    "/reference/pools-megafilter",
    "CoinGecko Onchain Megafilter (CoinGecko-verified, high-liquidity Solana pools)"
  );

  const includedMap = new Map<string, NonNullable<CgMegafilterPayload["included"]>[number]>();
  for (const inc of res.data?.included ?? []) {
    if (inc.id) includedMap.set(inc.id, inc);
  }

  const seenMints = new Set<string>();
  const candidates: RotateCandidate[] = [];

  for (const pool of res.data?.data ?? []) {
    const baseTokenId = pool.relationships?.base_token?.data?.id;
    const dexId = pool.relationships?.dex?.data?.id;
    const tokenObj = baseTokenId ? includedMap.get(baseTokenId) : undefined;
    const mint =
      tokenObj?.attributes?.address ||
      (baseTokenId?.startsWith("solana_") ? baseTokenId.slice("solana_".length) : "");

    if (!mint || ROTATE_EXCLUDED_MINTS.has(mint) || seenMints.has(mint)) continue;

    const priceUsd = Number(pool.attributes?.base_token_price_usd ?? 0);
    const poolLiquidityUsd = Number(pool.attributes?.reserve_in_usd ?? 0);
    const volume24hUsd = Number(pool.attributes?.volume_usd?.h24 ?? 0);
    const h24Change = pool.attributes?.price_change_percentage?.h24;
    const h24PriceChangePct =
      h24Change !== null && h24Change !== undefined ? Number(h24Change) : null;

    // Require CoinGecko-listed asset (filters out spoofed pools & rugs)
    if (!tokenObj?.attributes?.coingecko_coin_id) continue;

    // Guard against spoofed reserves, crashing pools, and Unicode homoglyph tickers
    if (
      !Number.isFinite(priceUsd) ||
      priceUsd <= 0 ||
      poolLiquidityUsd < 500_000 ||
      poolLiquidityUsd > 500_000_000
    ) {
      continue;
    }
    if (h24PriceChangePct !== null && h24PriceChangePct < -25) continue;

    const symbol =
      tokenObj?.attributes?.symbol ||
      pool.attributes?.name?.split("/")[0]?.trim() ||
      mint.slice(0, 4);

    if (!/^[A-Za-z0-9$.\-_ ]{1,16}$/.test(symbol)) continue;

    seenMints.add(mint);

    candidates.push({
      mint,
      symbol,
      name: tokenObj?.attributes?.name || symbol,
      decimals: Number(tokenObj?.attributes?.decimals ?? 6),
      priceUsd,
      poolLiquidityUsd,
      volume24hUsd,
      h24PriceChangePct: Number.isFinite(h24PriceChangePct ?? NaN) ? h24PriceChangePct : null,
      dexName: dexId || "Solana DEX",
      poolAddress: pool.attributes?.address || "",
    });

    if (candidates.length >= 5) break;
  }

  return { candidates, citation: res.citation };
}

export async function fetchLiveTokenPrices(
  mints: string[]
): Promise<{ prices: Record<string, number>; citation: Citation }> {
  const unique = Array.from(new Set(mints.filter(Boolean))).slice(0, 30);
  const res = await cgFetch<{
    data?: { attributes?: { token_prices?: Record<string, string> } };
  }>(
    `/onchain/simple/networks/solana/token_price/${unique.join(",")}`,
    "/reference/onchain-simple-price",
    "Live pre-flight Solana token prices for slippage protection"
  );
  const raw = res.data?.data?.attributes?.token_prices ?? {};
  const prices: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const num = Number(v);
    if (Number.isFinite(num)) prices[k] = num;
  }
  return { prices, citation: res.citation };
}

interface CgInsightRaw {
  title?: string;
  description?: string;
  related_coin_ids?: string[];
  posted_at?: string;
}

export async function fetchCoinInsightsSafe(
  coinId: string,
  matchedSymbol: string,
  perPage = 2
): Promise<{ items: CoinInsightItem[]; citation: Citation } | null> {
  try {
    const res = await cgFetch<CgInsightRaw[]>(
      `/insights?coin_id=${encodeURIComponent(coinId)}&per_page=${perPage}`,
      "/reference/insights",
      `Live CoinGecko research insights for ${matchedSymbol} (${coinId})`
    );
    const arr = Array.isArray(res.data) ? res.data : [];
    const items: CoinInsightItem[] = arr
      .filter((i) => i.title && i.description)
      .map((i) => ({
        title: String(i.title),
        description: String(i.description),
        relatedCoinIds: Array.isArray(i.related_coin_ids) ? i.related_coin_ids : [coinId],
        postedAt: i.posted_at || new Date().toISOString(),
        matchedSymbol,
      }));
    if (items.length === 0) return null;
    return { items, citation: res.citation };
  } catch {
    return null;
  }
}

interface CgCategoryRaw {
  id?: string;
  name?: string;
  market_cap_change_24h?: number | null;
}

export async function fetchCategoriesMapSafe(): Promise<{
  map: Map<string, { name: string; change24hPct: number }>;
  citation: Citation;
} | null> {
  try {
    const res = await cgFetch<CgCategoryRaw[]>(
      "/coins/categories?order=market_cap_desc",
      "/reference/coins-categories",
      "Global crypto sector 24h performance for macro-dip vs. laggard detection"
    );
    const map = new Map<string, { name: string; change24hPct: number }>();
    for (const c of Array.isArray(res.data) ? res.data : []) {
      if (!c.name || typeof c.market_cap_change_24h !== "number") continue;
      map.set(c.name.toLowerCase(), {
        name: c.name,
        change24hPct: c.market_cap_change_24h,
      });
    }
    return { map, citation: res.citation };
  } catch {
    return null;
  }
}

interface CgTokenOhlcvPayload {
  data?: {
    attributes?: {
      ohlcv_list?: Array<[number, number, number, number, number, number]>;
    };
  };
}

export async function fetchTokenOhlcv30dSafe(
  mint: string
): Promise<{ sparkline: number[]; trendPct: number | null; citation: Citation } | null> {
  try {
    const res = await cgFetch<CgTokenOhlcvPayload>(
      `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/ohlcv/day?limit=30`,
      "/reference/token-ohlcv-token-address",
      `30-day daily price OHLCV for ${mint.slice(0, 6)}...`
    );
    const list = res.data?.data?.attributes?.ohlcv_list ?? [];
    if (list.length < 2) return null;
    // CoinGecko returns newest-first; reverse to chronological close prices
    const closes = [...list]
      .reverse()
      .map((row) => Number(row[4]))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (closes.length < 2) return null;
    const trendPct = ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100;
    return {
      sparkline: closes.slice(-24),
      trendPct,
      citation: res.citation,
    };
  } catch {
    return null;
  }
}
