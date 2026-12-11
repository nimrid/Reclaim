"use client";

import React, { useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { Check, Copy, ExternalLink, LogOut, Moon, Sun, Wallet } from "lucide-react";
import { truncateAddress } from "@/lib/format";
import { useTheme } from "./providers";

export function Navbar() {
  const { publicKey, connected, connecting, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const { theme, toggleTheme } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const address = publicKey?.toBase58() ?? "";

  const handleCopy = async () => {
    if (!address) return;
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-strong bg-surface shadow-xs">
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
              className="text-foreground"
            >
              <path
                d="M3 12.5V3.5H8.2C10.1 3.5 11.4 4.6 11.4 6.3C11.4 7.7 10.5 8.7 9.1 9L12.5 12.5H10.1L7 9.2H4.8V12.5H3ZM4.8 7.7H8C9 7.7 9.6 7.2 9.6 6.3C9.6 5.4 9 4.9 8 4.9H4.8V7.7Z"
                fill="currentColor"
              />
            </svg>
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="font-serif text-2xl tracking-tight text-foreground">Reclaim</span>
            <span className="hidden rounded-full border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-flex">
              Solana Mainnet
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-surface text-muted-foreground transition-colors duration-100 hover:bg-surface-subtle hover:text-foreground active:translate-y-px"
          >
            {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>

          {!connected ? (
            <button
              type="button"
              disabled={connecting}
              onClick={() => setVisible(true)}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity duration-100 hover:opacity-90 active:translate-y-px disabled:pointer-events-none disabled:opacity-50"
            >
              <Wallet className="h-4 w-4" />
              <span>{connecting ? "Connecting..." : "Connect wallet"}</span>
            </button>
          ) : (
            <div className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((o) => !o)}
                aria-expanded={menuOpen}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 font-mono text-xs font-medium text-foreground tabular-nums transition-colors duration-100 hover:bg-surface-subtle active:translate-y-px"
              >
                <span className="h-2 w-2 rounded-full bg-positive" aria-hidden="true" />
                <span>{truncateAddress(address)}</span>
              </button>

              {menuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setMenuOpen(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute right-0 z-50 mt-2 w-52 rounded-xl border border-border bg-surface p-1.5 shadow-lg">
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-foreground transition-colors duration-100 hover:bg-surface-subtle"
                    >
                      {copied ? (
                        <Check className="h-4 w-4 text-positive" />
                      ) : (
                        <Copy className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span>{copied ? "Copied!" : "Copy address"}</span>
                    </button>
                    <a
                      href={`https://solscan.io/account/${address}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-foreground transition-colors duration-100 hover:bg-surface-subtle"
                    >
                      <ExternalLink className="h-4 w-4 text-muted-foreground" />
                      <span>View on Solscan</span>
                    </a>
                    <div className="my-1 border-t border-border" />
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        disconnect();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-destructive transition-colors duration-100 hover:bg-destructive-soft"
                    >
                      <LogOut className="h-4 w-4" />
                      <span>Disconnect</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

