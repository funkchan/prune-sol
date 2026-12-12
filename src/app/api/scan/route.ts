import { PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { DEMO_WALLET, demoLots } from "@/lib/demo";
import { scanLots } from "@/lib/harvest-engine";
import { scanWallet } from "@/lib/live-scan";
import { scanRequestSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request." }, { status: 400 });
  }
  const parsed = scanRequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Enter a wallet, valid tax rates, and a lot method." }, { status: 400 });
  const { wallet, rates, method } = parsed.data;
  const asOf = new Date().toISOString();
  if (!wallet || wallet.toLowerCase() === DEMO_WALLET) {
    return NextResponse.json({
      mode: "demo",
      asOf,
      lots: scanLots(demoLots, rates, asOf),
      warnings: ["Illustrative data only. No wallet or live market data is used in demo mode."],
    }, { headers: { "Cache-Control": "no-store" } });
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
  try {
    const result = await scanWallet(wallet, rates, method, asOf, alchemyKey, coingeckoKey);
    if (!result.lots.length && !result.incomplete) {
      return NextResponse.json({ mode: "demo", asOf, lots: scanLots(demoLots, rates, asOf), warnings: ["No unrealized losses were found in the observed preview. Showing illustrative DEMO WALLET data, not this wallet's holdings.", ...result.warnings] }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ mode: "live", asOf, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && error.message.includes("RPC busy, retry in a minute")) {
      return NextResponse.json({ error: "RPC busy, retry in a minute" }, { status: 503, headers: { "Retry-After": "60" } });
    }
    console.error("Wallet scan failed; check the RPC provider and server configuration.");
    return NextResponse.json({ error: "Wallet scan failed. Check your RPC connection and try again." }, { status: 502 });
  }
}
