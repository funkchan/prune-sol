import "server-only";
import { CoinGeckoClient } from "./coingecko";
import { fetchWalletHistory, SOL_MINT } from "./solana-history";
import { quoteReplacements } from "./jupiter";
import { remainingLots, scanLots, type Acquisition, type Disposal, type LotMethod, type TaxLot, type TaxRates } from "./harvest-engine";

export async function scanWallet(wallet: string, rates: TaxRates, method: LotMethod, asOf: string, alchemyKey: string, coingeckoKey: string) {
  const history = await fetchWalletHistory(wallet, alchemyKey);
  const market = new CoinGeckoClient(coingeckoKey);
  const excludedAssets = new Set<string>();
  const mints = [...new Set(history.changes.filter((change) => change.quantity > 0 && history.balances[change.mint]).map((change) => change.mint))];
  for (const asset of mints.slice(6)) excludedAssets.add(asset);
  const lots: TaxLot[] = [];
  let incomplete = history.truncatedHistory || history.missingTransactions > 0 || mints.length > 6;
  let replacementWarnings = 0;
  for (const asset of mints.slice(0, 6)) {
    const mint = asset === "native:SOL" ? SOL_MINT : asset;
    try {
      const [spot, pools] = await Promise.all([market.spotPrice(mint), market.poolDepths(mint)]);
      const pool = pools[0];
      if (!pool) throw new Error("Pool data unavailable for historical pricing");
      const changes = history.changes.filter((change) => change.mint === asset);
      const acquisitions: Acquisition[] = [];
      const disposals: Disposal[] = [];
      for (const change of changes) {
        const date = new Date(change.timestamp * 1000).toISOString();
        if (change.quantity > 0) acquisitions.push({ id: `${change.signature}-${asset}`, mint: asset, acquiredAt: date, quantity: change.quantity, costPerToken: await market.priceAtTimestamp(pools.map((candidate) => candidate.address), mint, change.timestamp) });
        else disposals.push({ mint: asset, quantity: -change.quantity, disposedAt: date });
      }
      const remaining = remainingLots(acquisitions, disposals, method);
      let held = history.balances[asset].quantity;
      const observed = remaining.reduce((sum, lot) => sum + lot.quantity, 0);
      if (observed - held > Math.max(1e-10, held * 1e-8)) {
        incomplete = true;
        excludedAssets.add(asset);
        continue;
      }
      for (const lot of remaining.sort((a, b) => b.acquiredAt.localeCompare(a.acquiredAt))) {
        const quantity = Math.min(held, lot.quantity);
        if (quantity > 1e-10) lots.push({ ...lot, mint, quantity, symbol: asset === "native:SOL" ? "SOL" : pool.symbol, name: asset === "native:SOL" ? "Solana" : pool.name, decimals: history.balances[asset].decimals, spotPrice: spot.price, change24h: spot.change24h, poolLiquidityUsd: pool.liquidityUsd });
        held -= quantity;
      }
      if (held > 1e-10) { incomplete = true; excludedAssets.add(asset); }
    } catch (error) {
      incomplete = true;
      console.error(`Unable to scan token ${mint}:`, error instanceof Error ? error.message : "Unknown error");
      excludedAssets.add(asset);
    }
  }
  for (const asset of Object.keys(history.balances)) {
    if (!mints.includes(asset)) { incomplete = true; excludedAssets.add(asset); }
  }
  const result = scanLots(lots, rates, asOf);
  for (const lot of result) {
    if (lot.status !== "HARVEST") continue;
    const quote = await quoteReplacements(lot);
    lot.replacements = quote.replacements;
    if (quote.warnings.length) replacementWarnings++;
  }
  const warnings = [
    `Preview only: checked ${history.signaturesChecked} recent signatures. Transfers are not verified taxable events; older activity, Token-2022, protocol decoding, and rent are not reconstructed.`,
  ];
  if (incomplete) {
    warnings.push(`Scan coverage is limited${history.truncatedHistory ? " by history or account limits" : ""}${history.missingTransactions ? `; ${history.missingTransactions} transactions were unavailable` : ""}. Review with a tax professional.`);
  }
  if (replacementWarnings) warnings.push(`Replacement route estimates were unavailable for ${replacementWarnings} eligible ${replacementWarnings === 1 ? "lot" : "lots"}.`);
  return { lots: result, warnings, excludedCount: excludedAssets.size, incomplete };
}
