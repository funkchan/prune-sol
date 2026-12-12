import "server-only";
import { CoinGeckoClient, CoinGeckoError } from "./coingecko";
import { fetchWalletHistory, SOL_MINT } from "./solana-history";
import { quoteReplacements } from "./jupiter";
import { remainingLots, scanLots, type Acquisition, type Disposal, type LotMethod, type TaxLot, type TaxRates } from "./harvest-engine";

export class MarketDataUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`CoinGecko is unavailable (HTTP ${status}). Retry the scan shortly.`);
    this.name = "MarketDataUnavailableError";
  }
}

export async function scanWallet(
  wallet: string,
  rates: TaxRates,
  method: LotMethod,
  asOf: string,
  alchemyKey: string,
  coingeckoKey: string,
  signal: AbortSignal,
) {
  const market = new CoinGeckoClient(coingeckoKey, undefined, signal);
  const history = await fetchWalletHistory(wallet, alchemyKey, signal, async (mints) => {
    const prices = await market.spotPrices(mints);
    return Object.fromEntries(Object.entries(prices).map(([mint, price]) => [mint, price.price]));
  });
  const excludedAssets = new Set<string>();
  const allMints = [...new Set(history.changes.filter((change) => change.quantity > 0 && history.balances[change.mint]).map((change) => change.mint))];
  const mints = allMints.sort((a, b) => (history.balanceUsd[b] ?? -1) - (history.balanceUsd[a] ?? -1)).slice(0, 6);
  for (const asset of allMints) if (!mints.includes(asset)) excludedAssets.add(asset);
  const lots: TaxLot[] = [];
  let incomplete = history.truncatedHistory || history.missingTransactions > 0 || allMints.length > 6;
  let replacementWarnings = 0;
  let marketFailures = 0;
  let marketFailureStatus: number | null = null;
  for (const asset of mints) {
    const mint = asset === "native:SOL" ? SOL_MINT : asset;
    try {
      const [spot, pools] = await Promise.all([market.spotPrice(mint), market.poolDepths(mint)]);
      const pool = pools[0];
      if (!pool) throw new Error("Pool data unavailable for historical pricing");
      const changes = history.changes.filter((change) => change.mint === asset);
      const acquisitions: Acquisition[] = [];
      const disposals: Disposal[] = [];
      for (const change of changes) {
        const acquiredAt = new Date(change.timestamp * 1000).toISOString();
        if (change.quantity > 0) acquisitions.push({ id: `${change.signature}-${asset}`, mint: asset, acquiredAt, quantity: change.quantity, costPerToken: 0 });
        else disposals.push({ mint: asset, quantity: -change.quantity, disposedAt: acquiredAt });
      }

      if (method === "HIFO") {
        for (const acquisition of acquisitions) {
          acquisition.costPerToken = await market.priceAtTimestamp(pools.map((candidate) => candidate.address), mint, Date.parse(acquisition.acquiredAt) / 1000);
        }
      }
      const remaining = remainingLots(acquisitions, disposals, method);
      if (method === "FIFO") {
        for (const lot of remaining) {
          lot.costPerToken = await market.priceAtTimestamp(pools.map((candidate) => candidate.address), mint, Date.parse(lot.acquiredAt) / 1000);
        }
      }
      let held = history.balances[asset].quantity;
      const observed = remaining.reduce((sum, lot) => sum + lot.quantity, 0);
      const balanceEpsilon = history.balances[asset].quantity * Number.EPSILON * 64;
      if (observed - held > Math.max(balanceEpsilon, Number.MIN_VALUE)) {
        incomplete = true;
        excludedAssets.add(asset);
        continue;
      }
      for (const lot of remaining.sort((a, b) => b.acquiredAt.localeCompare(a.acquiredAt))) {
        const quantity = Math.min(held, lot.quantity);
        if (quantity > balanceEpsilon) lots.push({
          ...lot,
          mint,
          quantity,
          symbol: asset === "native:SOL" ? "SOL" : pool.symbol,
          name: asset === "native:SOL" ? "Solana" : pool.name,
          decimals: history.balances[asset].decimals,
          spotPrice: spot.price,
          change24h: spot.change24h,
          poolLiquidityUsd: pool.liquidityUsd,
        });
        held -= quantity;
      }
      if (held > balanceEpsilon) { incomplete = true; excludedAssets.add(asset); }
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof CoinGeckoError && (error.status === 401 || error.status === 403 || error.status === 429)) {
        marketFailures++;
        marketFailureStatus = error.status;
      }
      incomplete = true;
      console.error(`Unable to scan token ${mint}:`, error instanceof Error ? error.message : "Unknown market data error");
      excludedAssets.add(asset);
    }
  }
  if (marketFailures > mints.length / 2 && marketFailureStatus !== null) {
    throw new MarketDataUnavailableError(marketFailureStatus);
  }
  for (const asset of Object.keys(history.balances)) {
    if (!allMints.includes(asset)) { incomplete = true; excludedAssets.add(asset); }
  }
  const result = scanLots(lots, rates, asOf);
  for (const lot of result) {
    if (lot.status !== "HARVEST") continue;
    const quote = await quoteReplacements(lot, signal);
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
