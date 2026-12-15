import "server-only";
import { Connection, LAMPORTS_PER_SOL, PublicKey, SolanaJSONRPCError, SolanaJSONRPCErrorCode } from "@solana/web3.js";

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const SOL_MINT = "So11111111111111111111111111111111111111112";
const MAX_SIGNATURES = 100;
const MAX_TOKEN_ACCOUNTS = 10;
const MAX_RANKED_MINTS = 200;
const ACCOUNT_SIGNATURES = 20;
const SCAN_BUDGET_MS = 45_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RATE_LIMIT_RETRIES = 5;
const HISTORY_CACHE_TTL_MS = 10 * 60_000;
const HISTORY_CACHE_MAX_ENTRIES = 200;

let requestQueue = Promise.resolve();
let nextRequestAt = 0;
const historyCache = new Map<string, { expiresAt: number; history: WalletHistory }>();

export interface TokenChange { signature: string; timestamp: number; mint: string; quantity: number }
export interface WalletHistory {
  balances: Record<string, { quantity: number; decimals: number }>;
  balanceUsd: Record<string, number>;
  changes: TokenChange[];
  signaturesChecked: number;
  missingTransactions: number;
  truncatedHistory: boolean;
}

class RpcRateLimitError extends Error {
  constructor() {
    super("RPC busy, retry in a minute");
    this.name = "RpcRateLimitError";
  }
}

class RpcScanDeadlineError extends Error {
  constructor() {
    super("Alchemy RPC scan exceeded its 45-second budget.");
    this.name = "RpcScanDeadlineError";
  }
}

function retryAfterMs(response: Response, retry: number): number {
  const backoff = Math.min(4_000, 500 * 2 ** retry);
  const jitteredBackoff = Math.floor(backoff * (0.8 + Math.random() * 0.4));
  const value = response.headers.get("retry-after");
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(jitteredBackoff, seconds * 1000);
    const dateDelay = Date.parse(value) - Date.now();
    if (Number.isFinite(dateDelay)) return Math.max(jitteredBackoff, dateDelay);
  }
  return jitteredBackoff;
}

function configuredMinIntervalMs(): number {
  const value = process.env.ALCHEMY_MIN_INTERVAL_MS;
  if (value === undefined) return 250;
  const interval = Number(value);
  return Number.isInteger(interval) && interval >= 0 ? interval : 250;
}

function isRateLimitError(error: unknown): boolean {
  return error instanceof RpcRateLimitError || (error instanceof Error && error.message === "RPC busy, retry in a minute");
}

function cloneHistory(history: WalletHistory): WalletHistory {
  return {
    ...history,
    balances: Object.fromEntries(Object.entries(history.balances).map(([mint, balance]) => [mint, { ...balance }])),
    balanceUsd: { ...history.balanceUsd },
    changes: history.changes.map((change) => ({ ...change })),
  };
}

function safeRpcError(error: unknown, apiKey: string): Error {
  const message = error instanceof Error ? error.message : "RPC request failed";
  const safe = message
    .replace(/https?:\/\/[^/\s]+\/v2\/[^?\s"'`]*/gi, "Alchemy RPC URL [redacted]")
    .replaceAll(apiKey, "[redacted]")
    .replaceAll(encodeURIComponent(apiKey), "[redacted]");
  return new Error(safe);
}

async function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw signal.reason;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function waitForQueue(previous: Promise<void>, timeoutMs: number, signal: AbortSignal): Promise<void> {
  const timeoutController = new AbortController();
  const deadline = waitFor(timeoutMs, AbortSignal.any([signal, timeoutController.signal]))
    .then(() => { throw new RpcScanDeadlineError(); });
  try {
    await Promise.race([previous, deadline]);
  } finally {
    timeoutController.abort();
  }
}

async function fetchWalletHistoryImpl(
  wallet: string,
  apiKey: string,
  signal?: AbortSignal,
  getSpotPrices?: (mints: string[]) => Promise<Record<string, number>>,
): Promise<WalletHistory> {
  const owner = new PublicKey(wallet);
  const startedAt = Date.now();
  const operationController = new AbortController();
  const operationSignal = signal ? AbortSignal.any([signal, operationController.signal]) : operationController.signal;
  const pacedFetch: typeof fetch = async (input, init) => {
    for (let retry = 0; ; retry++) {
      if (operationSignal.aborted) throw operationSignal.reason;
      let unlock = () => {};
      const previous = requestQueue;
      requestQueue = new Promise<void>((resolve) => { unlock = resolve; });
      try {
        const remainingBeforePacing = SCAN_BUDGET_MS - (Date.now() - startedAt);
        if (remainingBeforePacing <= 0) throw new RpcScanDeadlineError();
        await waitForQueue(previous, remainingBeforePacing, operationSignal);
        const pacingDelay = Math.max(0, nextRequestAt - Date.now());
        if (pacingDelay >= remainingBeforePacing) throw new RpcScanDeadlineError();
        if (pacingDelay) await waitFor(pacingDelay, operationSignal);
        const remainingBeforeRequest = SCAN_BUDGET_MS - (Date.now() - startedAt);
        if (remainingBeforeRequest <= 0) throw new RpcScanDeadlineError();
        nextRequestAt = Date.now() + configuredMinIntervalMs();
        const requestSignal = AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remainingBeforeRequest));
        const combinedSignal = AbortSignal.any([operationSignal, requestSignal]);
        let response: Response;
        try {
          response = await fetch(input, { ...init, signal: combinedSignal });
        } catch (error) {
          if (operationSignal.aborted) throw operationSignal.reason;
          if (requestSignal.aborted) throw new Error("Alchemy RPC request timed out.");
          throw safeRpcError(error, apiKey);
        }
        if (response.status !== 429) return response;
        if (retry >= MAX_RATE_LIMIT_RETRIES) throw new RpcRateLimitError();
        const delay = retryAfterMs(response, retry);
        if (delay >= SCAN_BUDGET_MS - (Date.now() - startedAt)) throw new RpcRateLimitError();
        await waitFor(delay, operationSignal);
      } finally {
        unlock();
      }
    }
  };
  const connection = new Connection(`https://solana-mainnet.g.alchemy.com/v2/${encodeURIComponent(apiKey)}`, {
    commitment: "confirmed",
    fetch: pacedFetch,
    disableRetryOnRateLimit: true,
  });
  let accounts: Awaited<ReturnType<Connection["getParsedTokenAccountsByOwner"]>>;
  let ownerSignatures: Awaited<ReturnType<Connection["getSignaturesForAddress"]>>;
  let solBalance: number;
  try {
    [accounts, ownerSignatures, solBalance] = await Promise.all([
      connection.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM }),
      connection.getSignaturesForAddress(owner, { limit: MAX_SIGNATURES }),
      connection.getBalance(owner),
    ]);
  } catch (error) {
    operationController.abort();
    throw error instanceof Error && error.message.includes("RPC busy, retry in a minute") ? error : safeRpcError(error, apiKey);
  }
  const balances: WalletHistory["balances"] = {};
  const accountMints = new Map<string, number>();
  for (const account of accounts.value) {
    const info = account.account.data.parsed.info;
    const amount = Number(info.tokenAmount.uiAmountString);
    if (Number.isFinite(amount) && amount > 0) {
      const current = balances[info.mint];
      balances[info.mint] = { quantity: (current?.quantity ?? 0) + amount, decimals: info.tokenAmount.decimals };
      accountMints.set(info.mint, (accountMints.get(info.mint) ?? 0) + amount);
    }
  }
  const rankCandidates = [...accountMints]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_RANKED_MINTS);
  let tokenPrices: Record<string, number> = {};
  if (getSpotPrices && rankCandidates.length) {
    tokenPrices = await getSpotPrices([...new Set([...rankCandidates.map(([mint]) => mint), SOL_MINT])]);
  }
  const balanceUsd: Record<string, number> = {};
  for (const [mint, quantity] of accountMints) {
    const price = tokenPrices[mint];
    if (price !== undefined) balanceUsd[mint] = quantity * price;
  }
  const rankedAccounts = accounts.value.map((account) => {
    const info = account.account.data.parsed.info;
    const amount = Number(info.tokenAmount.uiAmountString);
    const price = tokenPrices[info.mint];
    return { account, valueUsd: price === undefined ? -1 : amount * price };
  }).sort((a, b) => b.valueUsd - a.valueUsd);
  const signaturesById = new Map(ownerSignatures.map((signature) => [signature.signature, signature]));
  let truncatedHistory = ownerSignatures.length === MAX_SIGNATURES || accounts.value.length > MAX_TOKEN_ACCOUNTS || accountMints.size > MAX_RANKED_MINTS;
  for (const { account } of rankedAccounts.slice(0, MAX_TOKEN_ACCOUNTS)) {
    let accountSignatures: Awaited<ReturnType<Connection["getSignaturesForAddress"]>>;
    try {
      accountSignatures = await connection.getSignaturesForAddress(account.pubkey, { limit: ACCOUNT_SIGNATURES });
    } catch (error) {
      if (!isRateLimitError(error)) throw error;
      truncatedHistory = true;
      break;
    }
    if (accountSignatures.length === ACCOUNT_SIGNATURES) truncatedHistory = true;
    for (const signature of accountSignatures) signaturesById.set(signature.signature, signature);
  }
  if (signaturesById.size > MAX_SIGNATURES) truncatedHistory = true;
  const signatures = [...signaturesById.values()].sort((a, b) => b.slot - a.slot).slice(0, MAX_SIGNATURES);
  const NATIVE_SOL = "native:SOL";
  if (solBalance > 0) balances[NATIVE_SOL] = { quantity: solBalance / LAMPORTS_PER_SOL, decimals: 9 };
  if (tokenPrices[SOL_MINT] !== undefined && balances[NATIVE_SOL]) {
    balanceUsd[NATIVE_SOL] = balances[NATIVE_SOL].quantity * tokenPrices[SOL_MINT];
  }
  const successful = signatures.filter((signature) => !signature.err);
  const changes: TokenChange[] = [];
  let missingTransactions = 0;
  for (const [index, signature] of successful.entries()) {
    let tx: Awaited<ReturnType<Connection["getParsedTransaction"]>>;
    try {
      tx = await connection.getParsedTransaction(signature.signature, { maxSupportedTransactionVersion: 0 });
    } catch (error) {
      if (error instanceof SolanaJSONRPCError && error.code === SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION) {
        missingTransactions++;
        continue;
      }
      if (isRateLimitError(error)) {
        missingTransactions += successful.length - index;
        truncatedHistory = true;
        break;
      }
      throw error;
    }
    if (!tx?.meta || !tx.blockTime) { missingTransactions++; continue; }
    if (tx.meta.err) continue;
    const amounts: Record<string, number> = {};
    for (const [sign, tokenBalances] of [[-1, tx.meta.preTokenBalances], [1, tx.meta.postTokenBalances]] as const) {
      for (const balance of tokenBalances ?? []) {
        if (balance.owner !== wallet) continue;
        const amount = Number(balance.uiTokenAmount.uiAmountString);
        if (Number.isFinite(amount)) amounts[balance.mint] = (amounts[balance.mint] ?? 0) + sign * amount;
      }
    }
    const ownerIndex = tx.transaction.message.accountKeys.findIndex((key) => key.pubkey.equals(owner));
    if (ownerIndex >= 0) {
      const pre = tx.meta.preBalances[ownerIndex];
      const post = tx.meta.postBalances[ownerIndex];
      if (pre !== undefined && post !== undefined) {
        const fee = ownerIndex === 0 ? tx.meta.fee : 0;
        amounts[NATIVE_SOL] = (post - pre + fee) / LAMPORTS_PER_SOL;
      }
    }
    for (const [mint, quantity] of Object.entries(amounts)) {
      if (Math.abs(quantity) > 1e-10) changes.push({ signature: signature.signature, timestamp: tx.blockTime, mint, quantity });
    }
  }
  return { balances, balanceUsd, changes, signaturesChecked: signatures.length, missingTransactions, truncatedHistory };
}

export async function fetchWalletHistory(
  wallet: string,
  apiKey: string,
  signal?: AbortSignal,
  getSpotPrices?: (mints: string[]) => Promise<Record<string, number>>,
): Promise<WalletHistory> {
  const cacheKey = new PublicKey(wallet).toBase58();
  if (signal?.aborted) throw signal.reason;
  const cached = historyCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      historyCache.delete(cacheKey);
      historyCache.set(cacheKey, cached);
      return cloneHistory(cached.history);
    }
    historyCache.delete(cacheKey);
  }
  try {
    const history = await fetchWalletHistoryImpl(wallet, apiKey, signal, getSpotPrices);
    if (!signal?.aborted) {
      historyCache.delete(cacheKey);
      historyCache.set(cacheKey, { expiresAt: Date.now() + HISTORY_CACHE_TTL_MS, history: cloneHistory(history) });
      while (historyCache.size > HISTORY_CACHE_MAX_ENTRIES) {
        const oldestKey = historyCache.keys().next().value;
        if (oldestKey === undefined) break;
        historyCache.delete(oldestKey);
      }
    }
    return history;
  } catch (error) {
    if (error instanceof Error && error.name === "CoinGeckoError") throw error;
    throw safeRpcError(error, apiKey);
  }
}
