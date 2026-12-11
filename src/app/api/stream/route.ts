import { NextRequest } from "next/server";
import { evaluateLiveTickForSentinel } from "@/lib/sentinel";

export interface LiveTokenTick {
  mint: string;
  priceUsd: number;
  priceChange24hPct: number | null;
  poolLiquidityUsd: number | null;
  volume24hUsd: number | null;
  updatedAt: number;
}

const G1_IDENTIFIER = JSON.stringify({ channel: "OnchainSimpleTokenPrice" });
const C1_IDENTIFIER = JSON.stringify({ channel: "CGSimplePrice" });

/**
 * Server-side CoinGecko WebSocket (G1 OnchainSimpleTokenPrice + C1 CGSimplePrice) -> SSE proxy.
 * Keeps COINGECKO_API_KEY strictly on the server while streaming live Solana token prices,
 * pool liquidity, live SOL/USD, and real-time (<2s) Sentinel + Telegram DM triggers.
 */
export async function GET(request: NextRequest) {
  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  const wallet = request.nextUrl.searchParams.get("wallet")?.trim() || "";
  const mintsParam = request.nextUrl.searchParams.get("mints")?.trim() || "";
  const mints = Array.from(
    new Set(
      mintsParam
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean)
    )
  ).slice(0, 20);

  if (!apiKey || apiKey === "CG-your-pro-analyst-api-key-here") {
    return new Response(JSON.stringify({ error: "COINGECKO_API_KEY not configured." }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (mints.length === 0) {
    return new Response(JSON.stringify({ error: "No mints provided." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let ws: WebSocket | null = null;
      let heartbeat: ReturnType<typeof setInterval> | null = null;

      const sendEvent = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      request.signal.addEventListener("abort", cleanup);

      try {
        const wsUrl = `wss://stream.coingecko.com/v1?x_cg_pro_api_key=${encodeURIComponent(apiKey)}`;
        ws = new WebSocket(wsUrl);

        ws.addEventListener("open", () => {
          sendEvent("status", { state: "connected", count: mints.length });
          ws?.send(JSON.stringify({ command: "subscribe", identifier: G1_IDENTIFIER }));
          ws?.send(JSON.stringify({ command: "subscribe", identifier: C1_IDENTIFIER }));
        });

        ws.addEventListener("message", async (event) => {
          if (closed) return;
          try {
            const raw = typeof event.data === "string" ? event.data : String(event.data);
            const parsed = JSON.parse(raw) as {
              type?: string;
              identifier?: string;
              c?: string;
              i?: string;
              ta?: string;
              p?: number;
              pp?: number;
              tr?: number;
              r?: number;
              v?: number;
              t?: number;
              message?: {
                c?: string;
                i?: string;
                ta?: string;
                p?: number;
                pp?: number;
                tr?: number;
                r?: number;
                v?: number;
                t?: number;
              };
            };

            if (parsed.type === "confirm_subscription") {
              if (parsed.identifier === G1_IDENTIFIER) {
                ws?.send(
                  JSON.stringify({
                    command: "message",
                    identifier: G1_IDENTIFIER,
                    data: JSON.stringify({
                      "network_id:token_addresses": mints.map((m) => `solana:${m}`),
                      action: "set_tokens",
                    }),
                  })
                );
                sendEvent("status", { state: "subscribed", count: mints.length });
              } else if (parsed.identifier === C1_IDENTIFIER) {
                ws?.send(
                  JSON.stringify({
                    command: "message",
                    identifier: C1_IDENTIFIER,
                    data: JSON.stringify({
                      coin_id: ["solana"],
                      vs_currencies: ["usd"],
                      action: "set_tokens",
                    }),
                  })
                );
              }
              return;
            }

            const payload = parsed.c ? parsed : parsed.message?.c ? parsed.message : null;
            if (!payload) return;

            // C1: Live SOL/USD reference price
            if (payload.c === "C1" && payload.i === "solana" && typeof payload.p === "number") {
              sendEvent("sol_price", {
                priceUsd: payload.p,
                updatedAt: typeof payload.t === "number" ? payload.t : Math.floor(Date.now() / 1000),
              });
              return;
            }

            // G1: Live Solana onchain token price & pool liquidity
            if (payload.c === "G1" && payload.ta && typeof payload.p === "number") {
              const tick: LiveTokenTick = {
                mint: payload.ta,
                priceUsd: payload.p,
                priceChange24hPct: typeof payload.pp === "number" ? payload.pp : null,
                poolLiquidityUsd:
                  typeof payload.tr === "number"
                    ? payload.tr
                    : typeof payload.r === "number"
                    ? payload.r
                    : null,
                volume24hUsd: typeof payload.v === "number" ? payload.v : null,
                updatedAt: typeof payload.t === "number" ? payload.t : Math.floor(Date.now() / 1000),
              };
              sendEvent("tick", tick);

              // Real-time Sentinel evaluation + per-user Telegram DM trigger
              if (wallet) {
                const triggered = await evaluateLiveTickForSentinel(wallet, tick);
                if (triggered.length > 0) {
                  sendEvent("sentinel_triggered", { entries: triggered });
                }
              }
            }
          } catch {
            // ignore non-JSON frames
          }
        });

        ws.addEventListener("error", () => {
          sendEvent("status", { state: "error" });
        });

        ws.addEventListener("close", () => {
          sendEvent("status", { state: "closed" });
          cleanup();
        });

        heartbeat = setInterval(() => {
          sendEvent("ping", { ts: Date.now() });
        }, 25_000);
      } catch {
        sendEvent("status", { state: "error" });
        cleanup();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
