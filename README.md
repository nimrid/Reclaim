# Reclaim — Autonomous Solana Tax-Loss Harvest & Rent-Reclaim Agent

**Live App:** [https://reclaim-t5jb.onrender.com](https://reclaim-t5jb.onrender.com)

**Research, monitor, decide, and act on underwater Solana positions — with every figure grounded in live CoinGecko Analyst API data.**

Execution utilities like Sol Incinerator handle the mechanics of closing accounts or selling dead assets once you already know what to dump. **Reclaim is the AI decision, research, and monitoring layer**: it audits your live Solana realized gains vs. unrealized losses, scores every holding on a **4-Pillar Conviction Model** so you don't dump active ecosystems (`wNEAR`, `ZEC`, etc.) for a small tax offset, prioritizes Short-Term losses, recommends CoinGecko Megafilter rotation peers, monitors watch rules autonomously via **per-user Telegram DM alerts**, and executes zero-fee Jupiter swaps + `VersionedTransaction` SPL rent reclamation.

---

## How CoinGecko API is Used

Reclaim uses **14 live CoinGecko Pro / Analyst API endpoints + WebSocket (`G1` & `C1`) exclusively** (zero mock data or fabricated fallbacks). Every metric in the UI links directly to its source endpoint and UTC fetch timestamp via the **"Why?" Citations Drawer** and the **Agent Tool Trace**:

| CoinGecko Endpoint | How Reclaim Uses It |
| :--- | :--- |
| `GET /insights` | Powers the daily **"My Wallet Today"** brief filtered strictly to coins held in the user's wallet (viewable in-app and deliverable via 1-click Telegram DM). |
| `GET /coins/categories` | Compares each holding's 24h move against its global sector (*Macro Dip* vs. *Sector Laggard*). |
| `GET /onchain/networks/solana/tokens/{address}/ohlcv/day` | Renders the 30-day **Price vs. Holders Divergence** chart inside the Evidence Drawer. |
| `GET /onchain/wallets/{address}/pnl` | Pulls realized Solana PnL (target gains to offset), per-token unrealized PnL, and average buy cost basis. |
| `GET /onchain/wallets/{address}/balances` | Retrieves Solana token holdings, live USD value, 24h price change, and **DEX pool liquidity (`total_reserve_in_usd`)** per holding. |
| `GET /onchain/networks/solana/wallets/{address}/trades` | Reconstructs earliest acquisition timestamps to classify **Short-Term (<365d)** vs. **Long-Term (≥365d)** holding periods. |
| `GET /onchain/networks/solana/tokens/{address}` | Fetches 24h DEX volume, token logos, GT score, and live pool reserves (also used by the autonomous Sentinel). |
| `GET /onchain/networks/solana/tokens/{address}/holders_chart` | Measures 30-day unique holder growth to detect active recovery vs. dying demand. |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Surfaces top-10 supply concentration risk inside the Evidence Drawer. |
| `GET /onchain/networks/solana/tokens/{address}/top_traders` | Computes the **Smart-Money Exit Signal** (realized vs. unrealized retention of the top 5 profitable traders). |
| `GET /coins/{id}` | Powers the **4-Pillar Conviction Score** using global market rank, global 24h volume, 1Y performance, categories, and GitHub developer commits so active ecosystems (e.g., `wNEAR`, `ZEC`) are protected by default. |
| `GET /onchain/pools/megafilter` | Powers **Harvest & Rotate** by surfacing CoinGecko-listed, high-liquidity Solana pools (`cbBTC`, `WETH`, `ZEC`, `syrupUSDC`) as optional Jupiter swap destinations. |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Powers the **Live Jupiter vs. CoinGecko Spread Guard** immediately before signing swaps. |
| `WSS wss://stream.coingecko.com/v1` (`OnchainSimpleTokenPrice` `G1` + `CGSimplePrice` `C1`) | Server-side WebSocket → SSE proxy (`/api/stream`) streaming live Solana token prices, pool liquidity, real-time Sentinel triggers, and live SOL/USD rent valuation without exposing the API key to the browser. |
| `GET /simple/price?ids=solana&vs_currencies=usd` | Live SOL/USD pricing for exact rent-reclaim valuation. |

*Market prices, wallet PnL, pool liquidity, and holder analytics are powered by [CoinGecko API](https://www.coingecko.com/en/api).*

---

## Autonomous Agent & Monitoring Architecture

- **Tool-Calling AI Agent (`/api/agent`):** Multi-turn OpenAI-compatible tool-calling loop (`META_MODEL_API_BASE`) where the model is strictly barred from inventing figures and must call deterministic tools: `get_wallet_overview`, `deep_research_token`, `simulate_harvest_batch`, `find_rotation_peers`, and `create_sentinel_rule`. Every answer displays a live **Grounded Tool Trace**.
- **Autonomous Dec 31 Harvest Sentinel (`/api/sentinel`, `/api/sentinel/tick`, `/api/sentinel/cron` + `npm run sentinel`):** Persists per-wallet watch rules (`pool_liquidity_below`, `holders_drop_below`, `price_below`, `price_above`). Runs both in real time via CoinGecko `G1` WebSocket ticks AND 24/7 headless via `npm run sentinel` (zero browser tabs required). When a rule trips, Reclaim autonomously runs a grounded **AI Diagnosis** (pulling live `/insights`, `holders_chart`, `top_traders`, and `/coins/{id}`), logs the cited decision, and stages a ready-to-sign batch.
- **2-Way Per-User Telegram Bot (`/api/telegram`, `/api/telegram/webhook`):** Each user pairs their own Telegram account to their Solana wallet via a 1-click `@BotFather` deep-link (`t.me/<bot>?start=<code>`). Users receive triggered alerts with the AI Diagnosis directly in DM, and can message `/status`, `/brief`, or `/check` from their phone anytime.

---

## How Solana is Used

- **Wallet Integration:** Connects automatically via the Solana Wallet Standard (Phantom, Solflare, Backpack), plus a read-only address audit mode to inspect any mainnet wallet in seconds.
- **SPL Account & Dynamic Rent Discovery:** Queries `getMinimumBalanceForRentExemption(165)` live (adapting across Solana's 5-phase rent reduction rollout) and `getParsedTokenAccountsByOwner` for both `TOKEN_PROGRAM_ID` and `TOKEN_2022_PROGRAM_ID`, while auto-shielding single-unit 0-decimal SPL NFTs.
- **Non-Destructive Excess Rent Sweep (P-Token `WithdrawExcessLamports`):** Detects every kept/active SPL token account holding surplus lamports above the new rent-exempt floor and sweeps excess SOL back to the user via instruction discriminator `38` (`0x26`) — without closing accounts or touching token balances (0% fee).
- **Liquid Tax-Loss Swaps & Rotation:** Quotes and builds versioned swap transactions via the **Jupiter Swap API** (`Swap & Harvest` bucket — an explicit onchain DEX sale into USDC or a CoinGecko Megafilter peer) with an inline Jupiter vs. CoinGecko spread guard.
- **Atomic Burn & Rent Reclaim (`VersionedTransaction`):** Chunks up to 4 dead/empty SPL accounts per v0 `VersionedTransaction` using `createBurnInstruction` + `createCloseAccountInstruction`, returning 100% of each account's live locked SOL rent (0% protocol fee) directly to the user's wallet.
- **CPA Disposal Receipt:** Exports a timestamped CSV containing mint address, cost basis, CoinGecko fair-market value at disposal, realized loss, reclaimed SOL rent, and Solscan transaction signature.

---

## Setup & Local Run

1. **Install dependencies**
   ```bash
   npm install --legacy-peer-deps
   ```

2. **Configure environment variables**
   ```bash
   cp .env.example .env.local
   ```
   Fill in your keys in `.env.local` (never commit `.env` or `.env.local`):
   ```env
   COINGECKO_API_KEY=CG-your-pro-analyst-api-key-here
   NEXT_PUBLIC_SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
   META_MODEL_API_BASE=https://api.openai.com/v1
   META_MODEL_API_KEY=your-model-api-key-here
   META_MODEL_NAME=gpt-4o-mini
   # Optional: Per-user Telegram DM alerts via @BotFather
   TELEGRAM_BOT_TOKEN=
   NEXT_PUBLIC_TELEGRAM_BOT_USERNAME=
   ```

3. **Run the development server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

4. **(Optional) Run the 24/7 headless Sentinel worker**
   In a second terminal, keep autonomous monitoring + 2-way Telegram commands (`/status`, `/brief`, `/check`) running even with zero browser tabs open:
   ```bash
   npm run sentinel
   ```

---

## Screenshots

> Add 2–4 screenshots or GIFs in `public/screenshots/` before submitting (required by the hackathon checklist):
> 1. **Verdict Hero & 7-Column Positions Ledger** (showing `Live WS (G1 + C1)`, Excess Rent Sweep, and `My Wallet Today · CoinGecko Insights`)
> 2. **"Why?" Citations Drawer** (showing 4-Pillar Conviction Score, Sector-Relative Signal, 30d Price vs. Holders Divergence, and CoinGecko endpoint citations)
> 3. **AI Agent Tab** (showing multi-turn conversation + Grounded Tool Trace)
> 4. **Sentinel & Telegram Tab / Mobile DM** (showing triggered Autonomous AI Diagnosis + 2-way `/status` & `/brief` Telegram commands)

---

## Design Philosophy

Built around **Editorial Calm** (see `brand.md`): warm alabaster paper light mode (with a Quiet Obsidian dark toggle), `Instrument Serif` verdict headlines, `JetBrains Mono` tabular numerals, state-only semantic color, and a Pre-Flight Review Sheet before any irreversible onchain signature.

---

## Disclaimer & Tax Mechanics Note

Reclaim is an informational portfolio, research, and onchain execution tool—not tax, legal, or financial advice. **Swap & Harvest** executes an actual onchain DEX sale via Jupiter; **Burn & Reclaim** closes empty/dead SPL accounts to recover rent, and burning a token without a counterparty may be treated differently from a sale depending on your jurisdiction. Always consult a qualified CPA regarding capital-loss, disposal, and wash-sale rules where you file taxes.
