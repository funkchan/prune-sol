# Prune

Prune is a read-only Solana tax-loss harvesting **preview**. It estimates tax savings and pool slippage, obtains Jupiter replacement quotes when available, and exports an estimated Form 8949-style CSV. It does not connect a wallet, sign, trade, or file taxes.

Market data attribution: Data powered by [CoinGecko API](https://www.coingecko.com/en/api).

## Live demo

Visit [prune.selfhosters.me](https://prune.selfhosters.me). Judges can leave the wallet empty or click **Explore demo data** to see the full flow: overview, lot table, CSV export, and Form 8949 specimen. A live scan of your own wallet can take up to 45 seconds.

Example public wallet for a live scan: `45qwUCgCJZgVAKnwKA4MbYbzcMraVYGytat9yQZu19gN` (read-only; results change with market prices and recent activity, and a scan can take up to 45 seconds).

## How CoinGecko API is used

CoinGecko onchain token prices value holdings, token pools provide liquidity depth for the slippage estimate, and daily pool OHLCV provides acquisition-day cost basis. Historical pricing tries up to five pools and caps OHLCV requests per scan. Calls are made server-side; spot prices, pool information, and daily candles are cached for 15 minutes.

## How Solana is used

Read-only Solana mainnet RPC calls retrieve the SOL balance, SPL token accounts, wallet and token-account signatures, and parsed transactions to reconstruct acquisitions and disposals. Replacement quotes come from Jupiter. Prune never connects a wallet or signs transactions.

## Screenshots

![Desktop preview](docs/screenshots/desktop.png)
Desktop: the first screen of the live preview.

![Full desktop preview](docs/screenshots/desktop-full.png)
Desktop: the full-page preview.

<img src="docs/screenshots/mobile.png" alt="Mobile preview" width="320">
Mobile: the first screen of the live preview.

## Run locally

Requires Node.js 22.6 or later and npm.

```sh
npm install
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). An empty wallet shows clearly labeled demo data. For live analysis configure the server-only keys:

- `ALCHEMY_API_KEY`: Alchemy Solana mainnet RPC key.
- `COINGECKO_API_KEY`: CoinGecko Pro or Demo API key with access to the onchain price, pool, and OHLCV endpoints. `COINGECKO_PLAN` can explicitly select `pro` or `demo`; its default `auto` mode remembers a successful key plan for the process lifetime. Endpoint availability, historical coverage and rate limits depend on your plan.

Never put these keys in `NEXT_PUBLIC_` variables, source control, or client code. Do not enter a private key or seed phrase. Your public wallet address is sent to Alchemy; token mints and trade sizes are sent to CoinGecko and Jupiter for market data and quotes.

## Docker

Create `.env.local` as described above, then build and run the production image:

```sh
docker build -t prune .
docker run -p 127.0.0.1:3000:3000 --init --restart unless-stopped --env-file .env.local prune
```

The loopback-only port binding is intended for use behind a Cloudflare Tunnel; do not expose port 3000 publicly. Docker's `--env-file` does not strip quotes or `export`, so use plain `KEY=value` lines. The `.next/cache` used by `revalidate: 900` is ephemeral unless you mount it as persistent storage.

For a direct standalone production run without Docker, export the required runtime environment variables first:

```sh
npm run build
mkdir -p .next/standalone/.next
cp -R .next/static .next/standalone/.next/
cp -R public .next/standalone/ 2>/dev/null || true
node .next/standalone/server.js
```

## Method and limitations

- The live preview fetches the SOL balance, standard SPL token accounts, up to 100 recent wallet signatures, and up to 20 signatures for the 10 highest-value token accounts (ranked from prices for at most 200 candidate mints). It deduplicates and fetches at most 100 parsed transactions in paced batches. Owner token-balance changes and fee-adjusted native SOL changes are treated as acquisitions or disposals. This is **not** protocol-level swap decoding: transfers, internal moves, account rent, fees, wrapped SOL conversions, Token-2022, closed or additional token accounts, older transactions, and missing transactions can make history incomplete. Transfers do not necessarily establish a new cost basis. Native SOL and wrapped SOL are tracked separately.
- For observed remaining acquisitions, the open of that UTC day's CoinGecko onchain pool OHLCV candle estimates basis. It is not the execution price or an inherited transfer basis. Historical pricing tries up to five of the deepest returned pools, memoizes by pool and UTC day, and is capped at 40 OHLCV requests per scan. FIFO acquisition costs are requested only after FIFO disposal matching; HIFO needs historical acquisition costs to select the lots. If no candle is available (including plan or pool-history limits), that asset is excluded with a warning. Unknown acquisitions are excluded; an asset is excluded if observed lots exceed the actual balance or a disposal cannot be matched. At most six assets with observed acquisitions are processed. A missing lot is not evidence that no loss exists.
- Spot prices, 24-hour change, pool information, and daily candles are cached on the server for 15 minutes. Pool depth uses the deepest pool in CoinGecko's returned list; the API does not sort solely by liquidity and a deeper pool may be absent from that page. Slippage is `trade USD / (0.5 × pool liquidity USD + trade USD)`, multiplied by trade value. The gate holds when estimated slippage is **greater than or equal to** estimated tax savings, holds net benefits below $1, and marks missing liquidity illiquid. This approximation ignores actual pool reserves, fees, market movement, routing, and combined trades.
- Holding periods of up to 365 days use the selected short-term rate (default 24%); longer periods use the selected long-term rate (default 15%). These are simplified estimates, not guaranteed tax credits or determinations of applicable tax treatment.
- Replacement candidates are static, same-sector heuristics for a small set of tokens, **not measured correlations** or recommendations. Harvestable lots with a known candidate request a live Jupiter Lite quote. Unavailable quotes are explicitly labeled; unsupported tokens have no candidate. Quotes are indicative and expire. Prices and quantity conversions may be rounded.
- Empty input uses demo data. A live scan with no observed loss lots and no identified gaps also shows demo data with an explanatory warning. An incomplete scan remains a live preview and does not imply the wallet has no losses.
- The Form 8949 specimen and CSV contain unsold **estimates**, not completed dispositions. CSV downloads include scan mode, date, disclaimer, enriched property descriptions, and a filename of `prune-estimates-{demo|live}-{YYYY-MM-DD}.csv`. Harvest-only and all-loss-lot filters are available. Reconcile all transactions, ownership, holding periods, fees, disposal dates, proceeds, adjustments and actual cost basis with your CPA before filing.

Prune is not tax, legal, or investment advice.

## API and checks

- `GET /api/health`: basic service status; it does not disclose whether live-scan keys are configured.
- `POST /api/scan`: `{ "wallet": "" | "demo" | "<Solana address>", "rates": { "shortTerm": 0.24, "longTerm": 0.15 }, "method": "FIFO" | "HIFO" }`.
- `POST /api/export/csv?filter=harvest|all&mode=demo|live`: `{ "lots": [...], "rates": { "shortTerm": 0.24, "longTerm": 0.15 }, "asOf": "<scan timestamp>" }`. The server recomputes the gate from supplied lots; no live data is refreshed during export.
- POST routes require JSON, a same-origin `Origin`, and are rate-limited per IP and globally. Live scans have a 45-second deadline, two concurrent scan slots per server process, and a 10-minute in-process result cache keyed by wallet, tax rates, and lot method. Solana history requests share a process-wide pacer, configurable with `ALCHEMY_MIN_INTERVAL_MS` (default 250 ms), and completed wallet histories are cached for 10 minutes.

```sh
npm test
npm run typecheck
npm run build
```

The dependency overrides pin patched PostCSS for Next.js 15 and Jayson 5 for the Solana client. Jayson 5 is outside the Solana package's declared version range; the RPC compatibility test covers the single and batch requests used by this app. Revisit these overrides when upstream updates its dependencies.

Dependency install scripts are disabled in `.npmrc`; JavaScript fallbacks are used when optional native modules are unavailable.
