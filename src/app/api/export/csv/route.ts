import { NextResponse } from "next/server";
import { rateLimitResponse, readJsonBody, validatePostRequest } from "@/lib/api-security";
import { generateCsv, scanLots } from "@/lib/harvest-engine";
import { exportRequestSchema } from "@/lib/validation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const limited = rateLimitResponse(request, "csv-export", { perIp: 30, global: 600 });
  if (limited) return limited;
  const invalidRequest = validatePostRequest(request, 2 * 1024 * 1024);
  if (invalidRequest) return invalidRequest;
  const parsedBody = await readJsonBody(request, 2 * 1024 * 1024);
  if ("response" in parsedBody) return parsedBody.response;
  const parsed = exportRequestSchema.safeParse(parsedBody.value);
  if (!parsed.success) return NextResponse.json({ error: "Invalid export data." }, { status: 400 });
  const params = new URL(request.url).searchParams;
  const filter = params.get("filter") ?? "all";
  if (filter !== "all" && filter !== "harvest") return NextResponse.json({ error: "Filter must be harvest or all." }, { status: 400 });
  const mode = params.get("mode");
  if (mode !== "demo" && mode !== "live") return NextResponse.json({ error: "An explicit mode=demo or mode=live is required." }, { status: 400 });
  const lots = scanLots(parsed.data.lots, parsed.data.rates, parsed.data.asOf);
  const inputById = new Map(parsed.data.lots.map((lot) => [lot.id, lot]));
  for (const lot of lots) {
    if (lot.status === "HARVEST") lot.replacements = inputById.get(lot.id)?.replacements ?? [];
  }
  const csv = generateCsv(lots, filter, mode, parsed.data.asOf, parsed.data.warnings ?? []);
  const filename = `prune-estimates-${mode}-${parsed.data.asOf.slice(0, 10)}.csv`;
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
