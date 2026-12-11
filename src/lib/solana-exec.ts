import {
  Blockhash,
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createBurnInstruction,
  createCloseAccountInstruction,
} from "@solana/spl-token";
import type { DisposalReceiptRow, ExcessRentAccount, TokenHarvestItem } from "./types";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

const JUPITER_BASE =
  process.env.NEXT_PUBLIC_JUPITER_API_URL?.trim() || "https://lite-api.jup.ag/swap/v1";

export interface JupiterQuoteResponse {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  priceImpactPct: string;
  routePlan?: Array<{ swapInfo?: { label?: string } }>;
}

export async function fetchJupiterQuote(
  inputMint: string,
  amountRaw: string,
  outputMint = USDC_MINT,
  slippageBps = 100
): Promise<JupiterQuoteResponse> {
  const cleanAmount = amountRaw.split(".")[0] || "0";
  const url = `${JUPITER_BASE}/quote?inputMint=${encodeURIComponent(
    inputMint
  )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
    cleanAmount
  )}&slippageBps=${slippageBps}`;

  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`No Jupiter swap route available (${res.status}): ${text.slice(0, 120)}`);
  }
  return (await res.json()) as JupiterQuoteResponse;
}

export async function buildJupiterSwapTx(
  quoteResponse: JupiterQuoteResponse,
  userPublicKey: string
): Promise<VersionedTransaction> {
  const res = await fetch(`${JUPITER_BASE}/swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      quoteResponse,
      userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Failed to build Jupiter swap transaction: ${text.slice(0, 140)}`);
  }

  const data = (await res.json()) as { swapTransaction?: string };
  if (!data.swapTransaction) {
    throw new Error("Jupiter did not return a serialized swap transaction.");
  }

  const binary = atob(data.swapTransaction);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return VersionedTransaction.deserialize(bytes);
}

export interface BurnBatch {
  transaction: VersionedTransaction;
  items: TokenHarvestItem[];
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}

function parseRawBigInt(raw: string | undefined): bigint {
  if (!raw) return BigInt(0);
  const cleaned = raw.trim().split(".")[0];
  if (!/^\d+$/.test(cleaned)) return BigInt(0);
  return BigInt(cleaned);
}

/**
 * Builds atomic SPL burn + closeAccount VersionedTransactions (chunked 4 accounts per tx
 * so every v0 transaction stays compact and decodes cleanly in Phantom/Solflare).
 */
export async function buildBurnAndCloseTransactions(
  connection: Connection,
  owner: PublicKey,
  items: TokenHarvestItem[]
): Promise<BurnBatch[]> {
  const closable = items.filter((item) => item.tokenAccountAddress);
  if (closable.length === 0) {
    throw new Error(
      "No closable SPL token account addresses were resolved from Solana RPC. Configure a mainnet RPC in NEXT_PUBLIC_SOLANA_RPC_URL to execute burns."
    );
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const chunkSize = 4;
  const batches: BurnBatch[] = [];

  for (let i = 0; i < closable.length; i += chunkSize) {
    const chunk = closable.slice(i, i + chunkSize);
    const instructions: TransactionInstruction[] = [];

    for (const item of chunk) {
      const accountPubkey = new PublicKey(item.tokenAccountAddress!);
      const mintPubkey = new PublicKey(item.mint);
      const programId =
        item.tokenProgramId === TOKEN_2022_PROGRAM_ID.toBase58()
          ? TOKEN_2022_PROGRAM_ID
          : TOKEN_PROGRAM_ID;

      // Verify live onchain raw balance so burn + closeAccount never fails due to stale dust
      let rawAmount = parseRawBigInt(item.balanceRaw);
      try {
        const liveBal = await connection.getTokenAccountBalance(accountPubkey, "confirmed");
        rawAmount = parseRawBigInt(liveBal.value.amount);
      } catch {
        // Keep RPC-audited rawAmount if individual balance query rate-limits
      }

      if (rawAmount > BigInt(0)) {
        instructions.push(
          createBurnInstruction(accountPubkey, mintPubkey, owner, rawAmount, [], programId)
        );
      }
      instructions.push(
        createCloseAccountInstruction(accountPubkey, owner, owner, [], programId)
      );
    }

    const messageV0 = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: blockhash,
      instructions,
    }).compileToV0Message();

    const transaction = new VersionedTransaction(messageV0);
    // Local sanity check: verify clean binary serialization before handing to wallet
    const serialized = transaction.serialize();
    if (serialized.length > 1232) {
      throw new Error(`Batch transaction too large (${serialized.length} bytes). Select fewer tokens.`);
    }

    batches.push({
      transaction,
      items: chunk,
      blockhash,
      lastValidBlockHeight,
    });
  }

  return batches;
}

/**
 * P-Token / Token-2022 WithdrawExcessLamports (instruction discriminator byte 38 / 0x26).
 * Reclaims surplus SOL above the current rent-exempt minimum WITHOUT closing the account
 * or touching any token balances.
 */
export function createWithdrawExcessLamportsInstruction(
  source: PublicKey,
  destination: PublicKey,
  authority: PublicKey,
  programId: PublicKey = TOKEN_PROGRAM_ID
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from([38]),
  });
}

export interface ExcessRentBatch {
  transaction: VersionedTransaction;
  accounts: ExcessRentAccount[];
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}

/**
 * Builds non-destructive v0 VersionedTransactions to sweep excess rent lamports
 * from kept/active SPL token accounts (chunked 12 accounts per tx).
 */
export async function buildWithdrawExcessLamportsTransactions(
  connection: Connection,
  owner: PublicKey,
  accounts: ExcessRentAccount[]
): Promise<ExcessRentBatch[]> {
  if (accounts.length === 0) {
    throw new Error("No token accounts with excess rent lamports found.");
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const chunkSize = 12;
  const batches: ExcessRentBatch[] = [];

  for (let i = 0; i < accounts.length; i += chunkSize) {
    const chunk = accounts.slice(i, i + chunkSize);
    const instructions = chunk.map((acc) => {
      const programId =
        acc.programId === TOKEN_2022_PROGRAM_ID.toBase58()
          ? TOKEN_2022_PROGRAM_ID
          : TOKEN_PROGRAM_ID;
      return createWithdrawExcessLamportsInstruction(
        new PublicKey(acc.tokenAccountAddress),
        owner,
        owner,
        programId
      );
    });

    const messageV0 = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: blockhash,
      instructions,
    }).compileToV0Message();

    const transaction = new VersionedTransaction(messageV0);
    const serialized = transaction.serialize();
    if (serialized.length > 1232) {
      throw new Error(`Excess-rent sweep tx exceeded size limit (${serialized.length} bytes).`);
    }

    batches.push({
      transaction,
      accounts: chunk,
      blockhash,
      lastValidBlockHeight,
    });
  }

  return batches;
}

export function buildCsvContent(rows: DisposalReceiptRow[]): string {
  const header = [
    "Date (UTC)",
    "Action",
    "Token Symbol",
    "Token Name",
    "Mint Address",
    "Quantity",
    "Cost Basis (USD)",
    "Fair Market Value at Disposal (USD)",
    "Realized Loss (USD)",
    "Reclaimed Rent (SOL)",
    "Solana Tx Signature",
    "CoinGecko Data Citation",
  ];

  const escape = (val: string | number) => {
    const str = String(val);
    return str.includes(",") || str.includes('"') ? `"${str.replace(/"/g, '""')}"` : str;
  };

  const lines = rows.map((r) =>
    [
      r.disposedAt,
      r.action,
      r.symbol,
      r.name,
      r.mint,
      r.quantity,
      r.costBasisUsd.toFixed(2),
      r.fairMarketValueUsd.toFixed(2),
      r.realizedLossUsd.toFixed(2),
      r.reclaimedRentSol.toFixed(6),
      r.txSignature,
      r.coingeckoCitation,
    ]
      .map(escape)
      .join(",")
  );

  return [header.join(","), ...lines].join("\n");
}

export function triggerFileDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
