import { NextResponse } from "next/server";
import { generateCsv, scanLots } from "@/lib/harvest-engine";
import { exportRequestSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request." }, { status: 400 });
  }
  const parsed = exportRequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid export data." }, { status: 400 });
  const filter = new URL(request.url).searchParams.get("filter") ?? "all";
  if (filter !== "all" && filter !== "harvest") return NextResponse.json({ error: "Filter must be harvest or all." }, { status: 400 });
  const lots = scanLots(parsed.data.lots, parsed.data.rates, parsed.data.asOf);
  const inputById = new Map(parsed.data.lots.map((lot) => [lot.id, lot]));
  for (const lot of lots) {
    if (lot.status === "HARVEST") lot.replacements = inputById.get(lot.id)?.replacements ?? [];
  }
  const csv = generateCsv(lots, filter);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="prune-tax-lots.csv"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
