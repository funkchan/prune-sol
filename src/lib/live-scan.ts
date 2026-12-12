import "server-only";
import { CoinGeckoClient } from "./coingecko";
import { fetchWalletHistory, SOL_MINT } from "./solana-history";
import { quoteReplacements } from "./jupiter";
import { remainingLots, scanLots, type Acquisition, type Disposal, type LotMethod, type TaxLot, type TaxRates } from "./harvest-engine";

export async function scanWallet(wallet: string, rates: TaxRates, method: LotMethod, asOf: string, alchemyKey: string, coingeckoKey: string) {
  const history = await fetchWalletHistory(wallet, alchemyKey);
  const market = new CoinGeckoClient(coingeckoKey);
  const warnings = [
    `Preview only: checked ${history.signaturesChecked} recent wallet and token-account signatures; history may be incomplete${history.truncatedHistory ? " (signature or account limit reached)" : ""}${history.missingTransactions ? ` and ${history.missingTransactions} transactions were unavailable` : ""}. Token-2022, protocol decoding, rent and older activity are not reconstructed.`,
    "Transfers and SOL balance changes are treated as acquisitions/disposals, not verified taxable events. Daily OHLCV open is an estimated price, not actual execution price or transfer basis. Verify all lots with your CPA.",
  ];
  const mints = [...new Set(history.changes.filter((change) => change.quantity > 0 && history.balances[change.mint]).map((change) => change.mint))];
  if (mints.length > 6) warnings.push("Only the first six eligible assets are included in this preview.");
  const lots: TaxLot[] = [];
  let incomplete = history.truncatedHistory || history.missingTransactions > 0 || mints.length > 6;
  for (const asset of mints.slice(0, 6)) {
    const mint = asset === "native:SOL" ? SOL_MINT : asset;
    try {
      const [spot, pool] = await Promise.all([market.spotPrice(mint), market.poolDepth(mint)]);
      if (!pool) throw new Error("Pool data unavailable for historical pricing");
      const changes = history.changes.filter((change) => change.mint === asset);
      const acquisitions: Acquisition[] = [];
      const disposals: Disposal[] = [];
      for (const change of changes) {
        const date = new Date(change.timestamp * 1000).toISOString();
        if (change.quantity > 0) acquisitions.push({ id: `${change.signature}-${asset}`, mint: asset, acquiredAt: date, quantity: change.quantity, costPerToken: await market.priceAtTimestamp(pool.address, mint, change.timestamp) });
        else disposals.push({ mint: asset, quantity: -change.quantity, disposedAt: date });
      }
      const remaining = remainingLots(acquisitions, disposals, method);
      let held = history.balances[asset].quantity;
      const observed = remaining.reduce((sum, lot) => sum + lot.quantity, 0);
      if (observed - held > Math.max(1e-10, held * 1e-8)) {
        incomplete = true;
        warnings.push(`${pool.symbol}: observed lots exceed the current balance; missing disposals prevent reliable lot selection, so this asset is excluded.`);
        continue;
      }
      for (const lot of remaining.sort((a, b) => b.acquiredAt.localeCompare(a.acquiredAt))) {
        const quantity = Math.min(held, lot.quantity);
        if (quantity > 1e-10) lots.push({ ...lot, mint, quantity, symbol: asset === "native:SOL" ? "SOL" : pool.symbol, name: asset === "native:SOL" ? "Solana" : pool.name, decimals: history.balances[asset].decimals, spotPrice: spot.price, change24h: spot.change24h, poolLiquidityUsd: pool.liquidityUsd });
        held -= quantity;
      }
      if (held > 1e-10) { incomplete = true; warnings.push(`${pool.symbol}: some current holdings have no observed acquisition and are excluded.`); }
    } catch (error) {
      incomplete = true;
      console.error(`Unable to scan token ${mint}:`, error instanceof Error ? error.message : "Unknown error");
      warnings.push(`Could not estimate token ${mint}; market data or acquisition history is unavailable.`);
    }
  }
  for (const asset of Object.keys(history.balances)) {
    if (!mints.includes(asset)) { incomplete = true; warnings.push(`${asset === "native:SOL" ? "SOL" : asset}: no acquisition found in recent history; holding excluded.`); }
  }
  const result = scanLots(lots, rates, asOf);
  for (const lot of result) {
    if (lot.status !== "HARVEST") continue;
    const quote = await quoteReplacements(lot);
    lot.replacements = quote.replacements;
    warnings.push(...quote.warnings);
  }
  return { lots: result, warnings, incomplete };
}
