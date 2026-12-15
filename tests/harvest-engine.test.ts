import { strict as assert } from "node:assert";
import { test } from "node:test";
import { generateCsv, holdingPeriod, remainingLots, scanLots, type TaxLot } from "../src/lib/harvest-engine.ts";

const asOf = "2026-01-01T00:00:00.000Z";
const rates = { shortTerm: 0.24, longTerm: 0.15 };
const base: TaxLot = {
  id: "1", mint: "mint", symbol: "TOKEN", name: "Token", acquiredAt: "2025-01-02T00:00:00Z",
  quantity: 10, costPerToken: 20, spotPrice: 10, poolLiquidityUsd: 10000,
};

test("FIFO and HIFO choose different lots and reject incomplete history", () => {
  const acquisitions = [
    { id: "a", mint: "mint", acquiredAt: "2025-01-01", quantity: 2, costPerToken: 10 },
    { id: "b", mint: "mint", acquiredAt: "2025-02-01", quantity: 2, costPerToken: 20 },
  ];
  const disposals = [{ mint: "mint", quantity: 1, disposedAt: "2025-03-01" }];
  assert.deepEqual(remainingLots(acquisitions, disposals, "FIFO").map((lot) => lot.quantity), [1, 2]);
  assert.deepEqual(remainingLots(acquisitions, disposals, "HIFO").map((lot) => lot.quantity), [2, 1]);
  assert.throws(() => remainingLots(acquisitions, [{ ...disposals[0], quantity: 5 }], "FIFO"), /Insufficient acquisition history/);
});

test("holding period changes after the UTC calendar anniversary and selects the corresponding rate", () => {
  assert.equal(holdingPeriod("2025-01-01T00:00:00.000Z", asOf), "Short-Term");
  assert.equal(holdingPeriod("2024-12-31T23:59:59.999Z", asOf), "Long-Term");
  assert.equal(holdingPeriod("2025-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"), "Short-Term");
  assert.equal(holdingPeriod("2025-01-01T00:00:00.000Z", "2026-01-01T00:00:00.001Z"), "Long-Term");
  assert.equal(holdingPeriod("2024-02-29T12:00:00.000Z", "2025-03-01T12:00:00.000Z"), "Short-Term");
  assert.equal(holdingPeriod("2024-02-29T12:00:00.000Z", "2025-03-01T12:00:00.001Z"), "Long-Term");
  const lots = scanLots([base, { ...base, id: "old", acquiredAt: "2024-12-31T23:59:59.999Z" }], rates, asOf);
  assert.deepEqual(lots.map((lot) => lot.taxCredit), [24, 15]);
  assert.throws(() => holdingPeriod("2026-01-02T00:00:00Z", asOf));
});

test("large acquisition totals absorb only relative floating-point dust", () => {
  const acquisitions = [{ id: "large", mint: "mint", acquiredAt: "2025-01-01", quantity: 10_000_000, costPerToken: 1 }];
  assert.doesNotThrow(() => remainingLots(acquisitions, [{ mint: "mint", quantity: 10_000_000.0000001, disposedAt: "2025-02-01" }], "FIFO"));
  assert.deepEqual(remainingLots(acquisitions, [{ mint: "mint", quantity: 9_999_999.9999999, disposedAt: "2025-02-01" }], "FIFO"), []);
});

test("gate fails at equality and fails closed when liquidity is unavailable", () => {
  // $100 proceeds and $100 loss, 20% tax credit; $400 liquidity produces $20 slippage.
  const lots = scanLots([base, { ...base, id: "equal", poolLiquidityUsd: 800 }, { ...base, id: "thin", poolLiquidityUsd: 10 }, { ...base, id: "unknown", poolLiquidityUsd: null }, { ...base, id: "gain", costPerToken: 5 }], { shortTerm: 0.2, longTerm: 0.15 }, asOf);
  assert.deepEqual(lots.map((lot) => lot.status), ["HARVEST", "HOLD", "HOLD", "ILLIQUID"]);
  assert.equal(lots[1].slippageCost, 20);
  assert.equal(lots[1].netBenefit, 0);
  assert.equal(lots[3].netBenefit, null);
});

test("holds dust lots below one dollar of net benefit", () => {
  const [lot] = scanLots([{ ...base, costPerToken: 10.2, poolLiquidityUsd: 10_000_000 }], rates, asOf);
  assert.ok(lot.netBenefit !== null && lot.netBenefit > 0 && lot.netBenefit < 1);
  assert.equal(lot.status, "HOLD");
  assert.equal(lot.gateReason, "HOLD: Below $1 minimum");
});

test("CSV filters harvests, keeps two USD decimals and protects spreadsheet cells", () => {
  const lots = scanLots([{ ...base, mint: '=HYPERLINK("x")' }, { ...base, id: "blocked", poolLiquidityUsd: 10 }], rates, asOf);
  lots[0].replacements = [{ symbol: "OTHER", mint: "other", name: "Other", reason: "sector", outputAmount: "1", priceImpactPct: 0.2 }];
  const csv = generateCsv(lots, "harvest");
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /"Open \(unsold\)"/);
  assert.match(csv, /"Analytical estimate, not tax advice"/);
  assert.match(csv, /"Data powered by CoinGecko API \(https:\/\/www\.coingecko\.com\/en\/api\)"/);
  assert.match(csv, /"Wash-sale caveat"/);
  assert.match(csv, /"Description of property"/);
  assert.match(csv, /"100\.00","200\.00","-100\.00","Short-Term","24\.00"/);
  assert.match(csv, /"OTHER","HARVEST","live"/);
  assert.equal(csv.trim().split("\r\n").length, 6);
  assert.equal(generateCsv(lots, "all", "demo", asOf, ["review\r\nme"]).trim().split("\r\n").length, 8);
  assert.doesNotMatch(generateCsv(lots, "all", "demo", asOf, ["review\r\nme"]), /review\r\nme/);
  assert.ok(csv.endsWith("\r\n"));
});
