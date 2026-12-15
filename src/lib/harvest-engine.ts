export type LotMethod = "FIFO" | "HIFO";
export type LotStatus = "HARVEST" | "HOLD" | "ILLIQUID";
export type HoldingPeriod = "Short-Term" | "Long-Term";
export interface TaxRates { shortTerm: number; longTerm: number }
export const DEFAULT_TAX_RATES: TaxRates = { shortTerm: 0.24, longTerm: 0.15 };

export interface TaxLot {
  id: string;
  mint: string;
  symbol: string;
  name: string;
  acquiredAt: string;
  quantity: number;
  costPerToken: number;
  spotPrice: number;
  poolLiquidityUsd: number | null;
  decimals?: number;
  change24h?: number | null;
}

export interface Replacement {
  symbol: string;
  name: string;
  mint: string;
  reason: string;
  outputAmount: string | null;
  priceImpactPct: number | null;
}

export interface HarvestLot extends TaxLot {
  holdingPeriod: HoldingPeriod;
  proceeds: number;
  costBasis: number;
  loss: number;
  taxCredit: number;
  slippageCost: number | null;
  priceImpact: number | null;
  netBenefit: number | null;
  gateReason: string;
  status: LotStatus;
  replacements: Replacement[];
}

export interface Acquisition { id: string; mint: string; acquiredAt: string; quantity: number; costPerToken: number }
export interface Disposal { mint: string; quantity: number; disposedAt: string }

export function remainingLots(acquisitions: Acquisition[], disposals: Disposal[], method: LotMethod): Acquisition[] {
  const lots = acquisitions.map((lot) => ({ ...lot }));
  const quantityByMint = new Map<string, number>();
  for (const lot of lots) quantityByMint.set(lot.mint, (quantityByMint.get(lot.mint) ?? 0) + lot.quantity);
  const epsilonByMint = new Map([...quantityByMint].map(([mint, quantity]) => [mint, quantity * Number.EPSILON * 64]));
  for (const disposal of [...disposals].sort((a, b) => a.disposedAt.localeCompare(b.disposedAt))) {
    let remaining = disposal.quantity;
    const epsilon = epsilonByMint.get(disposal.mint) ?? Number.MIN_VALUE;
    const candidates = lots.filter((lot) => lot.mint === disposal.mint && lot.acquiredAt <= disposal.disposedAt && lot.quantity > epsilon);
    candidates.sort((a, b) => method === "HIFO"
      ? b.costPerToken - a.costPerToken || a.acquiredAt.localeCompare(b.acquiredAt)
      : a.acquiredAt.localeCompare(b.acquiredAt));
    for (const lot of candidates) {
      const used = Math.min(lot.quantity, remaining);
      lot.quantity = lot.quantity - used <= epsilon ? 0 : lot.quantity - used;
      remaining -= used;
      if (remaining <= epsilon) break;
    }
    if (remaining > epsilon) throw new Error(`Insufficient acquisition history for ${disposal.mint}`);
  }
  return lots.filter((lot) => lot.quantity > (epsilonByMint.get(lot.mint) ?? Number.MIN_VALUE));
}

export function holdingPeriod(acquiredAt: string, asOf: string): HoldingPeriod {
  const acquired = Date.parse(acquiredAt);
  const now = Date.parse(asOf);
  if (!Number.isFinite(acquired) || !Number.isFinite(now) || acquired > now) throw new Error("Invalid holding period dates");
  const anniversary = new Date(acquired);
  anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
  return now > anniversary.getTime() ? "Long-Term" : "Short-Term";
}

export function scanLots(lots: TaxLot[], rates: TaxRates, asOf: string): HarvestLot[] {
  if ([rates.shortTerm, rates.longTerm].some((rate) => !Number.isFinite(rate) || rate < 0 || rate > 1)) throw new Error("Tax rates must be between 0 and 1");
  return lots.map((lot) => {
    const period = holdingPeriod(lot.acquiredAt, asOf);
    const costBasis = lot.quantity * lot.costPerToken;
    const proceeds = lot.quantity * lot.spotPrice;
    const loss = Math.max(0, costBasis - proceeds);
    const taxCredit = loss * (period === "Long-Term" ? rates.longTerm : rates.shortTerm);
    const reserve = lot.poolLiquidityUsd === null ? 0 : lot.poolLiquidityUsd / 2;
    const priceImpact = reserve > 0 ? proceeds / (reserve + proceeds) : null;
    const slippageCost = priceImpact === null ? null : proceeds * priceImpact;
    const netBenefit = slippageCost === null ? null : taxCredit - slippageCost;
    const slippageExceedsCredit = slippageCost !== null && slippageCost >= taxCredit;
    const status: LotStatus = netBenefit === null ? "ILLIQUID" : slippageExceedsCredit || netBenefit < 1 ? "HOLD" : "HARVEST";
    const gateReason = status === "ILLIQUID" ? "Liquidity unavailable"
      : status === "HOLD" ? slippageExceedsCredit ? "HOLD: Slippage ≥ tax credit" : "HOLD: Below $1 minimum"
        : "Estimated tax credit exceeds slippage";
    return { ...lot, holdingPeriod: period, proceeds, costBasis, loss, taxCredit, priceImpact, slippageCost, netBenefit, gateReason, status, replacements: [] };
  }).filter((lot) => lot.loss > 0);
}

function csvCell(value: string | number, numeric = false): string {
  let text = String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  if (!numeric && typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function generateCsv(lots: HarvestLot[], filter: "all" | "harvest" = "all", mode: "demo" | "live" = "live", asOf = new Date().toISOString(), warnings: string[] = []): string {
  const header = ["Description of property", "Mint", "Date acquired", "Date sold", "Quantity", "Estimated proceeds (USD)", "Cost basis (USD)", "Estimated gain or loss (USD)", "Holding Period", "Est. Tax Credit (USD)", "Est. DEX Slippage (USD)", "Net Benefit (USD)", "Gate Reason", "Suggested Replacement", "Status", "Scan mode"];
  const rows = lots.filter((lot) => filter === "all" || lot.status === "HARVEST").map((lot) => [
    csvCell(`${lot.quantity} ${lot.symbol} (${lot.mint.slice(0, 8)})`), csvCell(lot.mint), csvCell(lot.acquiredAt.slice(0, 10)), csvCell("Open (unsold)"),
    csvCell(lot.quantity, true), csvCell(lot.proceeds.toFixed(2), true), csvCell(lot.costBasis.toFixed(2), true),
    csvCell((lot.proceeds - lot.costBasis).toFixed(2), true), csvCell(lot.holdingPeriod),
    csvCell(lot.taxCredit.toFixed(2), true), csvCell(lot.slippageCost?.toFixed(2) ?? "", true),
    csvCell(lot.netBenefit?.toFixed(2) ?? "", true), csvCell(lot.gateReason),
    csvCell(lot.replacements.map((replacement) => replacement.symbol).join("; ")), csvCell(lot.status), csvCell(mode),
  ].join(","));
  const metadata = [
    ["Prune tax-loss estimate", `${mode.toUpperCase()} scan`, asOf.slice(0, 10)],
    ["Analytical estimate, not tax advice"],
    ["Data powered by CoinGecko API (https://www.coingecko.com/en/api)"],
    ...warnings.slice(0, 3).map((warning) => ["Scan warning", warning.slice(0, 400)]),
    ["Wash-sale caveat", "Wash-sale rules and digital-asset tax treatment may apply; consult a qualified tax professional."],
  ].map((row) => row.map((cell) => csvCell(cell)).join(","));
  return [...metadata, header.map((cell) => csvCell(cell)).join(","), ...rows].join("\r\n") + "\r\n";
}
