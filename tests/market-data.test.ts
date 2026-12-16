import { strict as assert } from "node:assert";
import { test } from "node:test";
import { CoinGeckoClient, sanitizeTokenMetadata } from "../src/lib/coingecko.ts";
import { quoteReplacements } from "../src/lib/jupiter.ts";
import { scanLots } from "../src/lib/harvest-engine.ts";

test("CoinGecko switches to Demo headers and requests a matching daily candle", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; headers: Headers; revalidate: number | false | undefined }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, headers, revalidate: init?.next?.revalidate });
    if (url.startsWith("https://pro-api.")) return new Response("denied", { status: 401 });
    if (url.includes("/token_price/")) return Response.json({ data: { attributes: { token_prices: { mint: "2.5" }, h24_price_change_percentage: { mint: "-3.1" } } } });
    if (url.includes("/ohlcv/")) return Response.json({ data: { attributes: { ohlcv_list: [[1735689600, 3.75, 4, 3, 3.9, 100]] } } });
    return Response.json({ data: [{ attributes: { address: "pool", reserve_in_usd: "5000" }, relationships: { base_token: { data: { id: "solana_mint" } }, quote_token: { data: { id: "solana_other" } } } }], included: [{ id: "solana_mint", type: "token", attributes: { name: "Token", symbol: "TOK" } }] });
  };
  try {
    const client = new CoinGeckoClient("test-key");
    assert.deepEqual(await client.spotPrice("mint"), { price: 2.5, change24h: -3.1 });
    assert.equal((await client.poolDepth("mint"))?.liquidityUsd, 5000);
    assert.equal(await client.priceAtTimestamp("pool", "mint", 1735690200), 3.75);
    assert.equal(calls[0].headers.get("x-cg-pro-api-key"), "test-key");
    assert.equal(calls[1].headers.get("x-cg-demo-api-key"), "test-key");
    assert.equal(calls.length, 4);
    assert.ok(calls.every((call) => call.revalidate === 900));
    assert.match(calls[3].url, /before_timestamp=1735775999/);
    assert.match(calls[3].url, /token=mint/);
  } finally { globalThis.fetch = original; }
});

test("historical pricing excludes the next day's candle at the inclusive boundary", async () => {
  const original = globalThis.fetch;
  const day = 1735689600;
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    const before = Number(url.searchParams.get("before_timestamp"));
    assert.ok(before === day + 86400 || before === day + 86400 - 1);
    const candle = before === day + 86400
      ? [day + 86400, 9, 10, 8, 9.5, 100]
      : [day, 3.75, 4, 3, 3.9, 100];
    return Response.json({ data: { attributes: { ohlcv_list: [candle] } } });
  };
  try {
    const client = new CoinGeckoClient("boundary-test-key", "demo");
    assert.equal(await client.priceAtTimestamp("pool", "mint", day + 600), 3.75);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get("before_timestamp"), String(day + 86400 - 1));
  } finally { globalThis.fetch = original; }
});

test("CoinGecko auto mode remembers a Demo key and honors Retry-After on 429", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("https://pro-api.")) return new Response("denied", { status: 401 });
    if (calls.filter((call) => call.startsWith("https://api.coingecko.com")).length === 1) {
      return new Response("busy", { status: 429, headers: { "Retry-After": "0" } });
    }
    return Response.json({ data: { attributes: { token_prices: { mint: "2.5" } } } });
  };
  try {
    const first = new CoinGeckoClient("memo-test-key", "auto");
    assert.deepEqual(await first.spotPrice("mint"), { price: 2.5, change24h: null });
    const second = new CoinGeckoClient("memo-test-key", "auto");
    assert.deepEqual(await second.spotPrice("mint"), { price: 2.5, change24h: null });
    assert.equal(calls.filter((call) => call.startsWith("https://pro-api.")).length, 1);
    assert.equal(calls.filter((call) => call.startsWith("https://api.coingecko.com")).length, 3);
  } finally { globalThis.fetch = original; }
});

test("CoinGecko plan can force Demo mode and token metadata is sanitized", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/pools?")) {
      return Response.json({
        data: [{ attributes: { address: "pool", reserve_in_usd: "5000" }, relationships: { base_token: { data: { id: "solana_mint" } }, quote_token: { data: { id: "solana_other" } } } }],
        included: [{ id: "solana_mint", type: "token", attributes: { name: `  <Token>${String.fromCharCode(0)} Name  `, symbol: "t!ok" } }],
      });
    }
    return Response.json({ data: { attributes: { token_prices: { mint: "2.5" } } } });
  };
  try {
    const client = new CoinGeckoClient("forced-demo-key", "demo");
    assert.equal((await client.poolDepth("mint"))?.name, "Token Name");
    assert.equal((await client.poolDepth("mint"))?.symbol, "TOK");
    assert.ok(calls.every((url) => url.startsWith("https://api.coingecko.com")));
    assert.equal(sanitizeTokenMetadata(`bad${String.fromCharCode(10)}name`, 7), "badname");
  } finally { globalThis.fetch = original; }
});

test("historical pricing falls through the five deepest pools to a usable candle", async () => {
  const original = globalThis.fetch;
  const candleRequests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/pools?")) {
      return Response.json({
        data: Array.from({ length: 6 }, (_, index) => ({
          attributes: { address: `pool-${index + 1}`, reserve_in_usd: String(6000 - index * 1000) },
          relationships: { base_token: { data: { id: "solana_mint" } }, quote_token: { data: { id: "solana_usdc" } } },
        })),
        included: [{ id: "solana_mint", type: "token", attributes: { name: "Token", symbol: "TOK" } }],
      });
    }
    candleRequests.push(url);
    const poolNumber = Number(url.match(/pools\/pool-(\d+)/)?.[1]);
    return Response.json({ data: { attributes: { ohlcv_list: poolNumber === 5 ? [[1735689600, 3.75, 4, 3, 3.9, 100]] : [] } } });
  };
  try {
    const client = new CoinGeckoClient("test-key");
    const pools = await client.poolDepths("mint");
    assert.equal(pools.length, 5);
    assert.equal(await client.priceAtTimestamp(pools.map((pool) => pool.address), "mint", 1735690200), 3.75);
    assert.equal(candleRequests.length, 5);
    assert.match(candleRequests[4], /pools\/pool-5\/ohlcv/);
  } finally { globalThis.fetch = original; }
});

test("Jupiter quotes exact atomic input and reports unavailable routes", async () => {
  const original = globalThis.fetch;
  const mint = "So11111111111111111111111111111111111111112";
  const lot = scanLots([{ id: "1", mint, symbol: "SOL", name: "Solana", acquiredAt: "2025-01-01T00:00:00Z", quantity: 1.5, decimals: 9, costPerToken: 20, spotPrice: 10, poolLiquidityUsd: 10000 }], { shortTerm: 0.24, longTerm: 0.15 }, "2025-02-01T00:00:00Z")[0];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.searchParams.get("amount"), "1500000000");
    return Response.json({ inputMint: mint, outputMint: url.searchParams.get("outputMint"), inAmount: "1500000000", outAmount: "1250000000", priceImpactPct: "0.001", routePlan: [{}] });
  };
  try {
    const quoted = await quoteReplacements(lot);
    assert.equal(quoted.replacements[0].outputAmount, "1.25");
    assert.equal(quoted.replacements[0].priceImpactPct, 0.1);
    globalThis.fetch = async () => new Response("unavailable", { status: 503 });
    const fallback = await quoteReplacements(lot);
    assert.equal(fallback.replacements[0].outputAmount, null);
    assert.equal(fallback.warnings.length, 1);
  } finally { globalThis.fetch = original; }
});
