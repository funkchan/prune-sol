import "server-only";

export interface PoolDepth { address: string; liquidityUsd: number; symbol: string; name: string }
export interface SpotPrice { price: number; change24h: number | null }

export class CoinGeckoClient {
  private mode: "pro" | "demo" = "pro";
  private readonly apiKey: string;
  constructor(apiKey: string) { this.apiKey = apiKey; }

  private async get<T>(path: string): Promise<T> {
    const request = (mode: "pro" | "demo") => fetch(
      `${mode === "pro" ? "https://pro-api.coingecko.com" : "https://api.coingecko.com"}/api/v3${path}`,
      { headers: { [mode === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"]: this.apiKey }, next: { revalidate: 900 }, signal: AbortSignal.timeout(15000) },
    );
    let response = await request(this.mode);
    if (this.mode === "pro" && (response.status === 401 || response.status === 403)) {
      response = await request("demo");
      if (response.ok) this.mode = "demo";
    }
    if (!response.ok) throw new Error(`CoinGecko returned HTTP ${response.status}`);
    return response.json() as Promise<T>;
  }

  async spotPrice(mint: string): Promise<SpotPrice> {
    const data = await this.get<{ data: { attributes: { token_prices: Record<string, string>; h24_price_change_percentage?: Record<string, string> } } }>(
      `/onchain/simple/networks/solana/token_price/${encodeURIComponent(mint)}?include_24hr_price_change=true`,
    );
    const price = Number(data.data.attributes.token_prices[mint]);
    const rawChange = data.data.attributes.h24_price_change_percentage?.[mint];
    const change = rawChange === undefined || rawChange === null ? null : Number(rawChange);
    if (!Number.isFinite(price) || price <= 0) throw new Error("Spot price unavailable");
    return { price, change24h: change !== null && Number.isFinite(change) ? change : null };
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
    const pools = data.data.filter((pool) => [pool.relationships.base_token.data.id, pool.relationships.quote_token.data.id].includes(`solana_${mint}`)).map((pool) => ({
      address: pool.attributes.address, liquidityUsd: Number(pool.attributes.reserve_in_usd),
      symbol: token?.attributes.symbol ?? mint.slice(0, 6), name: token?.attributes.name ?? mint,
    })).filter((pool) => Number.isFinite(pool.liquidityUsd) && pool.liquidityUsd > 0)
      .sort((a, b) => b.liquidityUsd - a.liquidityUsd);
    return pools.slice(0, 5);
  }

  async priceAtTimestamp(pool: string | string[], mint: string, timestamp: number): Promise<number> {
    const day = Math.floor(timestamp / 86400) * 86400;
    for (const address of (Array.isArray(pool) ? pool : [pool]).slice(0, 5)) {
      try {
        const data = await this.get<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(
          `/onchain/networks/solana/pools/${encodeURIComponent(address)}/ohlcv/day?aggregate=1&before_timestamp=${day}&limit=1&currency=usd&token=${encodeURIComponent(mint)}`,
        );
        const candle = data.data.attributes.ohlcv_list[0];
        if (candle && candle[0] === day && Number.isFinite(candle[1]) && candle[1] > 0) return candle[1];
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("HTTP 404")) throw error;
      }
    }
    throw new Error("Historical daily candle unavailable across the top pools");
  }
}
