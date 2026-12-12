import "server-only";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const SOL_MINT = "So11111111111111111111111111111111111111112";
const MAX_SIGNATURES = 100;
const BATCH_SIZE = 5;
const MAX_TOKEN_ACCOUNTS = 10;
const ACCOUNT_SIGNATURES = 20;

export interface TokenChange { signature: string; timestamp: number; mint: string; quantity: number }
export interface WalletHistory {
  balances: Record<string, { quantity: number; decimals: number }>;
  changes: TokenChange[];
  signaturesChecked: number;
  missingTransactions: number;
  truncatedHistory: boolean;
}

export async function fetchWalletHistory(wallet: string, apiKey: string): Promise<WalletHistory> {
  const owner = new PublicKey(wallet);
  let requestQueue = Promise.resolve();
  let nextRequestAt = 0;
  const pacedFetch: typeof fetch = async (input, init) => {
    let unlock = () => {};
    const previous = requestQueue;
    requestQueue = new Promise<void>((resolve) => { unlock = resolve; });
    await previous;
    try {
      const delay = Math.max(0, nextRequestAt - Date.now());
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      nextRequestAt = Date.now() + 250;
      const response = await fetch(input, init);
      if (response.status === 429) throw new Error("RPC busy, retry in a minute");
      return response;
    } finally {
      unlock();
    }
  };
  const connection = new Connection(`https://solana-mainnet.g.alchemy.com/v2/${encodeURIComponent(apiKey)}`, {
    commitment: "confirmed",
    fetch: pacedFetch,
    disableRetryOnRateLimit: true,
  });
  const [accounts, ownerSignatures, solBalance] = await Promise.all([
    connection.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM }),
    connection.getSignaturesForAddress(owner, { limit: MAX_SIGNATURES }),
    connection.getBalance(owner),
  ]);
  const balances: WalletHistory["balances"] = {};
  for (const account of accounts.value) {
    const info = account.account.data.parsed.info;
    const amount = Number(info.tokenAmount.uiAmountString);
    if (Number.isFinite(amount) && amount > 0) {
      const current = balances[info.mint];
      balances[info.mint] = { quantity: (current?.quantity ?? 0) + amount, decimals: info.tokenAmount.decimals };
    }
  }
  const signaturesById = new Map(ownerSignatures.map((signature) => [signature.signature, signature]));
  let truncatedHistory = ownerSignatures.length === MAX_SIGNATURES || accounts.value.length > MAX_TOKEN_ACCOUNTS;
  for (const account of accounts.value.slice(0, MAX_TOKEN_ACCOUNTS)) {
    const accountSignatures = await connection.getSignaturesForAddress(account.pubkey, { limit: ACCOUNT_SIGNATURES });
    if (accountSignatures.length === ACCOUNT_SIGNATURES) truncatedHistory = true;
    for (const signature of accountSignatures) signaturesById.set(signature.signature, signature);
  }
  if (signaturesById.size > MAX_SIGNATURES) truncatedHistory = true;
  const signatures = [...signaturesById.values()].sort((a, b) => b.slot - a.slot).slice(0, MAX_SIGNATURES);
  // Native SOL and wrapped SOL share a pricing mint, but must not be mixed as tax lots.
  const NATIVE_SOL = "native:SOL";
  if (solBalance > 0) balances[NATIVE_SOL] = { quantity: solBalance / LAMPORTS_PER_SOL, decimals: 9 };
  const successful = signatures.filter((signature) => !signature.err);
  const changes: TokenChange[] = [];
  let missingTransactions = 0;
  for (let offset = 0; offset < successful.length; offset += BATCH_SIZE) {
    const batch = successful.slice(offset, offset + BATCH_SIZE);
    const transactions = await connection.getParsedTransactions(batch.map((signature) => signature.signature), { maxSupportedTransactionVersion: 0 });
    for (let i = 0; i < transactions.length; i++) {
      const tx = transactions[i];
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
        if (Math.abs(quantity) > 1e-10) changes.push({ signature: batch[i].signature, timestamp: tx.blockTime, mint, quantity });
      }
    }
  }
  return { balances, changes, signaturesChecked: signatures.length, missingTransactions, truncatedHistory };
}
