import "server-only";
import type { HarvestLot, Replacement } from "./harvest-engine";
import { SOL_MINT } from "./solana-history.ts";

type Candidate = Omit<Replacement, "outputAmount" | "priceImpactPct"> & { decimals: number };
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const CANDIDATES: Record<string, Candidate[]> = {
  [SOL_MINT]: [{ symbol: "mSOL", name: "Marinade Staked SOL", mint: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", decimals: 9, reason: "SOL ecosystem exposure" }],
  [BONK]: [{ symbol: "WIF", name: "dogwifhat", mint: WIF, decimals: 6, reason: "Solana meme token" }],
  [WIF]: [{ symbol: "BONK", name: "Bonk", mint: BONK, decimals: 5, reason: "Solana meme token" }],
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: [{ symbol: "JTO", name: "Jito", mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", decimals: 9, reason: "Solana DeFi ecosystem" }],
};

function formatAtomic(raw: string, decimals: number): string {
  const padded = raw.padStart(decimals + 1, "0");
  return decimals ? `${padded.slice(0, -decimals)}.${padded.slice(-decimals)}`.replace(/\.?0+$/, "") : padded;
}

export async function quoteReplacements(lot: HarvestLot, signal?: AbortSignal): Promise<{ replacements: Replacement[]; warnings: string[] }> {
  const candidates = (CANDIDATES[lot.mint] ?? []).filter((candidate) => candidate.mint !== lot.mint).slice(0, 2);
  const warnings: string[] = [];
  const replacements: Replacement[] = [];
  for (const candidate of candidates) {
    const { decimals, ...idea } = candidate;
    const fallback: Replacement = { ...idea, outputAmount: null, priceImpactPct: null };
    try {
      if (lot.decimals === undefined) throw new Error("input token decimals unavailable");
      const atomic = Math.floor(lot.quantity * 10 ** lot.decimals);
      if (!Number.isSafeInteger(atomic) || atomic < 1) throw new Error("input amount cannot be safely represented");
      const params = new URLSearchParams({ inputMint: lot.mint, outputMint: candidate.mint, amount: String(atomic), slippageBps: "50" });
      const requestTimeout = AbortSignal.timeout(10_000);
      const requestSignal = signal ? AbortSignal.any([signal, requestTimeout]) : requestTimeout;
      const response = await fetch(`https://lite-api.jup.ag/swap/v1/quote?${params}`, { cache: "no-store", signal: requestSignal });
      if (!response.ok) throw new Error(`Jupiter returned HTTP ${response.status}`);
      const data: { inputMint?: string; outputMint?: string; inAmount?: string; outAmount?: string; priceImpactPct?: string; routePlan?: unknown[] } = await response.json();
      const impact = Number(data.priceImpactPct);
      if (data.inputMint !== lot.mint || data.outputMint !== candidate.mint || data.inAmount !== String(atomic) ||
        !data.outAmount || !/^\d+$/.test(data.outAmount) || BigInt(data.outAmount) <= 0n ||
        data.priceImpactPct === undefined || !Number.isFinite(impact) || !Array.isArray(data.routePlan) || !data.routePlan.length) throw new Error("invalid quote response");
      replacements.push({ ...idea, outputAmount: formatAtomic(data.outAmount, decimals), priceImpactPct: impact * 100 });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      console.error(`Jupiter quote unavailable for ${lot.symbol}/${candidate.symbol}:`, error instanceof Error ? error.message : "unknown error");
      warnings.push(`${lot.symbol}/${candidate.symbol}: Jupiter quote unavailable; replacement is an unquoted idea.`);
      replacements.push(fallback);
    }
  }
  return { replacements, warnings };
}
