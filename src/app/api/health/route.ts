import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({
    status: "ok",
    liveScanConfigured: Boolean(process.env.ALCHEMY_API_KEY && process.env.COINGECKO_API_KEY),
  }, { headers: { "Cache-Control": "no-store" } });
}
