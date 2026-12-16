import "server-only";
import { createHash } from "node:crypto";

export interface PoolDepth { address: string; liquidityUsd: number; symbol: string; name: string }
export interface SpotPrice { price: number; change24h: number | null }
export type CoinGeckoPlan = "auto" | "pro" | "demo";

export class CoinGeckoError extends Error {
  readonly status: number;
  constructor(status: number, message = `CoinGecko returned HTTP ${status}`) {
    super(message);
    this.name = "CoinGeckoError";
    this.status = status;
  }
}

const modeByKey = new Map<string, Exclude<CoinGeckoPlan, "auto">>();
const MAX_HISTORICAL_CALLS = 40;
const MAX_MINTS_PER_PRICE_REQUEST = 25;

function retryDelay(response: Response, retry: number): number {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const dateDelay = Date.parse(header) - Date.now();
    if (Number.isFinite(dateDelay)) return Math.max(0, dateDelay);
  }
  return 400 * (retry + 1) + Math.floor(Math.random() * 250);
}

async function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delay);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Request aborted"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export function sanitizeTokenMetadata(value: string, maxLength: number): string {
  return value.normalize("NFKC").replace(/[\u0000-\u001f\u007f-\u009f<>]/g, "").trim().slice(0, maxLength);
}

export class CoinGeckoClient {
  private mode: Exclude<CoinGeckoPlan, "auto">;
  private readonly keyId: string;
  private readonly historicalPrices = new Map<string, Promise<number | null>>();
  private historicalCalls = 0;
  private readonly startedAt = Date.now();
  private readonly apiKey: string;
  private readonly signal?: AbortSignal;

  constructor(apiKey: string, plan: CoinGeckoPlan = (process.env.COINGECKO_PLAN ?? "auto") as CoinGeckoPlan, signal?: AbortSignal) {
    this.apiKey = apiKey;
    this.signal = signal;
    this.keyId = createHash("sha256").update(apiKey).digest("hex");
    if (plan !== "auto" && plan !== "pro" && plan !== "demo") {
      throw new Error("COINGECKO_PLAN must be pro, demo, or auto.");
    }
    this.mode = plan === "auto" ? modeByKey.get(this.keyId) ?? "pro" : plan;
    this.plan = plan;
  }

  private readonly plan: CoinGeckoPlan;

  private async request<T>(path: string, mode: Exclude<CoinGeckoPlan, "auto">): Promise<{ response: Response; data?: T }> {
    for (let retry = 0; ; retry++) {
      if (path.includes("/ohlcv/")) {
        if (this.historicalCalls >= MAX_HISTORICAL_CALLS) throw new Error("CoinGecko historical lookup limit reached for this scan.");
        this.historicalCalls++;
      }
      const response = await fetch(
        `${mode === "pro" ? "https://pro-api.coingecko.com" : "https://api.coingecko.com"}/api/v3${path}`,
        {
          headers: { [mode === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: this.apiKey },
          next: { revalidate: 900 },
          signal: this.signal,
        },
      );
      if (response.status !== 429 || retry >= 2) {
        if (response.ok) return { response, data: await response.json() as T };
        return { response };
      }
      const delay = retryDelay(response, retry);
      if (Date.now() - this.startedAt + delay + 10_000 >= 45_000) throw new CoinGeckoError(429);
      await waitForRetry(delay, this.signal);
    }
  }

  private async get<T>(path: string): Promise<T> {
    let result = await this.request<T>(path, this.mode);
    if (this.plan === "auto" && this.mode === "pro" && (result.response.status === 401 || result.response.status === 403)) {
      result = await this.request<T>(path, "demo");
      if (result.response.ok) {
        this.mode = "demo";
        modeByKey.set(this.keyId, "demo");
      }
    }
    if (!result.response.ok) throw new CoinGeckoError(result.response.status);
    if (this.plan === "auto" && this.mode === "pro") modeByKey.set(this.keyId, "pro");
    return result.data as T;
  }

  async spotPrices(mints: string[]): Promise<Record<string, SpotPrice>> {
    const results: Record<string, SpotPrice> = {};
    for (let offset = 0; offset < mints.length; offset += MAX_MINTS_PER_PRICE_REQUEST) {
      const batch = [...new Set(mints.slice(offset, offset + MAX_MINTS_PER_PRICE_REQUEST))];
      if (!batch.length) continue;
      const data = await this.get<{ data: { attributes: { token_prices: Record<string, string>; h24_price_change_percentage?: Record<string, string> } } }>(
        `/onchain/simple/networks/solana/token_price/${batch.map(encodeURIComponent).join(",")}?include_24hr_price_change=true`,
      );
      const prices = data.data.attributes.token_prices;
      const changes = data.data.attributes.h24_price_change_percentage ?? {};
      for (const mint of batch) {
        const price = Number(prices[mint]);
        const rawChange = changes[mint];
        const change = rawChange === undefined || rawChange === null ? null : Number(rawChange);
        if (Number.isFinite(price) && price > 0) results[mint] = { price, change24h: change !== null && Number.isFinite(change) ? change : null };
      }
    }
    return results;
  }

  async spotPrice(mint: string): Promise<SpotPrice> {
    const price = (await this.spotPrices([mint]))[mint];
    if (!price) throw new Error("Spot price unavailable");
    return price;
  }

  async poolDepth(mint: string): Promise<PoolDepth | null> {
    return (await this.poolDepths(mint))[0] ?? null;
  }

  async poolDepths(mint: string): Promise<PoolDepth[]> {
    const data = await this.get<{
      data: { attributes: { address: string; reserve_in_usd: string | null }; relationships: { base_token: { data: { id: string } }; quote_token: { data: { id: string } } } }[];
      included?: { id: string; type: string; attributes: { name: string; symbol: string } }[];
    }>(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools?include=base_token%2Cquote_token&page=1`);
    const token = data.included?.find((item) => item.id === `solana_${mint}` && item.type === "token");
    const rawSymbol = token?.attributes.symbol ?? mint.slice(0, 6);
    const rawName = token?.attributes.name ?? mint;
    const symbol = sanitizeTokenMetadata(rawSymbol, 16).replace(/[^a-zA-Z0-9._-]/g, "").toUpperCase() || mint.slice(0, 6);
    const name = sanitizeTokenMetadata(rawName, 64) || mint;
    return data.data.filter((pool) => [pool.relationships.base_token.data.id, pool.relationships.quote_token.data.id].includes(`solana_${mint}`)).map((pool) => ({
      address: pool.attributes.address, liquidityUsd: Number(pool.attributes.reserve_in_usd), symbol, name,
    })).filter((pool) => Number.isFinite(pool.liquidityUsd) && pool.liquidityUsd > 0)
      .sort((a, b) => b.liquidityUsd - a.liquidityUsd)
      .slice(0, 5);
  }

  async priceAtTimestamp(pool: string | string[], mint: string, timestamp: number): Promise<number> {
    const day = Math.floor(timestamp / 86400) * 86400;
    for (const address of (Array.isArray(pool) ? pool : [pool]).slice(0, 5)) {
      const key = `${address}:${day}:${mint}`;
      let candlePromise = this.historicalPrices.get(key);
      if (!candlePromise) {
        candlePromise = this.get<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(
          `/onchain/networks/solana/pools/${encodeURIComponent(address)}/ohlcv/day?aggregate=1&before_timestamp=${day + 86400 - 1}&limit=1&currency=usd&token=${encodeURIComponent(mint)}`,
        ).then((data) => {
          const candle = data.data.attributes.ohlcv_list.find((item) => item[0] === day);
          return candle && Number.isFinite(candle[1]) && candle[1] > 0 ? candle[1] : null;
        }).catch((error: unknown) => {
          if (error instanceof CoinGeckoError && error.status === 404) return null;
          throw error;
        });
        this.historicalPrices.set(key, candlePromise);
      }
      const price = await candlePromise;
      if (price !== null) return price;
    }
    throw new Error("Historical daily candle unavailable across the top pools");
  }
}
