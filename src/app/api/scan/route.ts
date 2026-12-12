import { PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { acquireScanSlot, getCachedScan, rateLimitResponse, readJsonBody, releaseScanSlot, setCachedScan, validatePostRequest } from "@/lib/api-security";
import { CoinGeckoError } from "@/lib/coingecko";
import { DEMO_WALLET, demoLots } from "@/lib/demo";
import { scanLots } from "@/lib/harvest-engine";
import { MarketDataUnavailableError, scanWallet } from "@/lib/live-scan";
import { scanRequestSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const limited = rateLimitResponse(request, "scan", { perIp: 5, global: 120 });
  if (limited) return limited;
  const invalidRequest = validatePostRequest(request, 16 * 1024);
  if (invalidRequest) return invalidRequest;
  const parsedBody = await readJsonBody(request, 16 * 1024);
  if ("response" in parsedBody) return parsedBody.response;
  const parsed = scanRequestSchema.safeParse(parsedBody.value);
  if (!parsed.success) return NextResponse.json({ error: "Enter a wallet, valid tax rates, and a lot method." }, { status: 400 });
  const { wallet, rates, method } = parsed.data;
  const asOf = new Date().toISOString();
  if (!wallet || wallet.toLowerCase() === DEMO_WALLET) {
    return NextResponse.json({
      mode: "demo",
      asOf,
      lots: scanLots(demoLots, rates, asOf),
      warnings: ["Illustrative data only. No wallet or live market data is used in demo mode."],
    }, { headers: NO_STORE });
  }
  try {
    new PublicKey(wallet);
  } catch {
    return NextResponse.json({ error: "Enter a valid Solana wallet address, or use demo mode." }, { status: 400 });
  }
  const alchemyKey = process.env.ALCHEMY_API_KEY;
  const coingeckoKey = process.env.COINGECKO_API_KEY;
  if (!alchemyKey || !coingeckoKey) {
    return NextResponse.json({ error: "Live scanning requires ALCHEMY_API_KEY and COINGECKO_API_KEY on the server. Try the demo instead." }, { status: 503 });
  }

  const cacheKey = JSON.stringify([wallet, rates.shortTerm, rates.longTerm, method]);
  const cached = getCachedScan(cacheKey);
  if (cached !== undefined) return NextResponse.json(cached, { headers: NO_STORE });
  if (!acquireScanSlot()) {
    return NextResponse.json({ error: "Live scans are busy. Retry shortly." }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
  }

  const deadline = AbortSignal.timeout(45_000);
  const signal = AbortSignal.any([request.signal, deadline]);
  try {
    const result = await scanWallet(wallet, rates, method, asOf, alchemyKey, coingeckoKey, signal);
    const response = !result.lots.length && !result.incomplete
      ? { mode: "demo", asOf, lots: scanLots(demoLots, rates, asOf), warnings: ["No unrealized losses were found in the observed preview. Showing illustrative DEMO WALLET data, not this wallet's holdings.", ...result.warnings] }
      : { mode: "live", asOf, ...result };
    setCachedScan(cacheKey, response);
    return NextResponse.json(response, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof Error && error.message.includes("RPC busy, retry in a minute")) {
      return NextResponse.json({ error: "RPC busy, retry in a minute" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "60" } });
    }
    if (error instanceof MarketDataUnavailableError) {
      return NextResponse.json({ error: error.message }, { status: 503, headers: NO_STORE });
    }
    if (error instanceof CoinGeckoError && (error.status === 401 || error.status === 403 || error.status === 429)) {
      return NextResponse.json({ error: `CoinGecko is unavailable (HTTP ${error.status}). Retry the scan shortly.` }, { status: 503, headers: NO_STORE });
    }
    if (deadline.aborted) {
      return NextResponse.json({ error: "Wallet scan timed out after 45 seconds. Retry shortly." }, { status: 504, headers: NO_STORE });
    }
    console.error("Wallet scan failed; check the RPC provider and server configuration.");
    return NextResponse.json({ error: "Wallet scan failed. Check your RPC connection and try again." }, { status: 502, headers: NO_STORE });
  } finally {
    releaseScanSlot();
  }
}
