import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { mock, test } from "node:test";
import { Connection, PublicKey, SolanaJSONRPCError, SolanaJSONRPCErrorCode } from "@solana/web3.js";
import { fetchWalletHistory } from "../src/lib/solana-history.ts";

test("Solana RPC client requests parsed transactions individually", async () => {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { body += chunk; });
    request.on("end", () => {
      const input: { id: string; method: string } | { id: string; method: string }[] = JSON.parse(body);
      if (Array.isArray(input)) {
        response.writeHead(400);
        response.end("Batch requests are unsupported");
        return;
      }
      methods.push(input.method);
      const result = input.method === "getTokenAccountsByOwner" ? { context: { slot: 1 }, value: [] }
        : input.method === "getSignaturesForAddress" ? [] : null;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: input.id, result }));
    });

  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Unable to start RPC test server");
    const connection = new Connection(`http://127.0.0.1:${address.port}`);
    const owner = new PublicKey("11111111111111111111111111111111");
    const accounts = await connection.getParsedTokenAccountsByOwner(owner, { programId: owner });
    const signatures = await connection.getSignaturesForAddress(owner, { limit: 50 });
    const transactions = [
      await connection.getParsedTransaction("signature-1", { maxSupportedTransactionVersion: 0 }),
      await connection.getParsedTransaction("signature-2", { maxSupportedTransactionVersion: 0 }),
    ];
    assert.deepEqual(accounts.value, []);
    assert.deepEqual(signatures, []);
    assert.deepEqual(transactions, [null, null]);
    assert.deepEqual(methods, ["getTokenAccountsByOwner", "getSignaturesForAddress", "getTransaction", "getTransaction"]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("wallet history includes and deduplicates token-account signatures", async () => {
  const owner = new PublicKey("11111111111111111111111111111111");
  const account = new PublicKey("So11111111111111111111111111111111111111112");
  const signature = { signature: "shared", slot: 1, err: null, memo: null, blockTime: 1700000000 };
  mock.method(Connection.prototype, "getParsedTokenAccountsByOwner", async () => ({
    context: { slot: 1 },
    value: [{ pubkey: account, account: { executable: false, owner, lamports: 1, rentEpoch: 0, data: { program: "spl-token", space: 165, parsed: { info: { mint: account.toBase58(), tokenAmount: { uiAmountString: "2", decimals: 9 } } } } } }],
  }));
  mock.method(Connection.prototype, "getBalance", async () => 1_000_000_000);
  mock.method(Connection.prototype, "getSignaturesForAddress", async (address: PublicKey) => address.equals(owner) ? [signature] : [signature, { ...signature, signature: "account-only", slot: 2 }]);
  const requested: string[] = [];
  mock.method(Connection.prototype, "getParsedTransaction", async (id: string, config?: { maxSupportedTransactionVersion?: number }) => {
    requested.push(id);
    assert.equal(config?.maxSupportedTransactionVersion, 0);
    if (id === "account-only") throw new SolanaJSONRPCError({ code: SolanaJSONRPCErrorCode.JSON_RPC_SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION, message: "Unsupported transaction version" });
    return {
      slot: 1, blockTime: 1700000000,
      transaction: { signatures: [id], message: { accountKeys: [{ pubkey: owner, signer: true, writable: true }], instructions: [], recentBlockhash: "blockhash" } },
      meta: { err: null, fee: 0, preBalances: [0], postBalances: [1_000_000_000] },
    };
  });
  try {
    const history = await fetchWalletHistory(owner.toBase58(), "test-key");
    assert.equal(history.signaturesChecked, 2);
    assert.equal(history.missingTransactions, 1);
    assert.deepEqual(requested, ["account-only", "shared"]);
    assert.deepEqual(history.changes, [{ signature: "shared", timestamp: 1700000000, mint: "native:SOL", quantity: 1 }]);
    assert.equal(history.balances[account.toBase58()].quantity, 2);
    assert.equal(history.balances["native:SOL"].quantity, 1);
  } finally { mock.restoreAll(); }
});

test("token account history is prioritized by estimated USD balance", async () => {
  const owner = new PublicKey("11111111111111111111111111111111");
  const lowerValue = new PublicKey("So11111111111111111111111111111111111111112");
  const higherValue = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const requested: string[] = [];
  mock.method(Connection.prototype, "getParsedTokenAccountsByOwner", async () => ({
    context: { slot: 1 },
    value: [
      { pubkey: lowerValue, account: { executable: false, owner, lamports: 1, rentEpoch: 0, data: { program: "spl-token", space: 165, parsed: { info: { mint: "low", tokenAmount: { uiAmountString: "1000", decimals: 6 } } } } } },
      { pubkey: higherValue, account: { executable: false, owner, lamports: 1, rentEpoch: 0, data: { program: "spl-token", space: 165, parsed: { info: { mint: "high", tokenAmount: { uiAmountString: "10", decimals: 6 } } } } } },
    ],
  }));
  mock.method(Connection.prototype, "getBalance", async () => 0);
  mock.method(Connection.prototype, "getSignaturesForAddress", async (address: PublicKey) => {
    if (!address.equals(owner)) requested.push(address.toBase58());
    return [];
  });
  try {
    await fetchWalletHistory(owner.toBase58(), "test-key", undefined, async () => ({ low: 0.001, high: 10 }));
    assert.deepEqual(requested, [higherValue.toBase58(), lowerValue.toBase58()]);
  } finally { mock.restoreAll(); }
});

test("wallet history surfaces other transaction RPC failures", async () => {
  const owner = new PublicKey("11111111111111111111111111111111");
  mock.method(Connection.prototype, "getParsedTokenAccountsByOwner", async () => ({ context: { slot: 1 }, value: [] }));
  mock.method(Connection.prototype, "getBalance", async () => 0);
  mock.method(Connection.prototype, "getSignaturesForAddress", async () => [{ signature: "tx", slot: 1, err: null, memo: null, blockTime: 1700000000 }]);
  mock.method(Connection.prototype, "getParsedTransaction", async () => { throw new Error("RPC unavailable"); });
  try {
    await assert.rejects(fetchWalletHistory(owner.toBase58(), "test-key"), /RPC unavailable/);
  } finally { mock.restoreAll(); }
});

test("Alchemy rate limits return a retry-friendly error and RPC calls are paced", async () => {
  const originalFetch = globalThis.fetch;
  const requestTimes: number[] = [];
  globalThis.fetch = async () => {
    requestTimes.push(Date.now());
    return new Response("rate limited", { status: 429 });
  };
  try {
    await assert.rejects(fetchWalletHistory("11111111111111111111111111111111", "test-key"), /RPC busy, retry in a minute/);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.ok(requestTimes.length >= 2);
    assert.ok(requestTimes[1] - requestTimes[0] >= 200);
  } finally { globalThis.fetch = originalFetch; }
});

test("Alchemy errors redact endpoint URLs and API keys", async () => {
  const originalFetch = globalThis.fetch;
  const apiKey = "sensitive-test-api-key";
  globalThis.fetch = async (input) => { throw new Error(`Request failed for ${String(input)}`); };
  try {
    await assert.rejects(fetchWalletHistory("11111111111111111111111111111111", apiKey), (error: Error) => {
      assert.doesNotMatch(error.message, /sensitive-test-api-key|g\.alchemy\.com/);
      return true;
    });
  } finally { globalThis.fetch = originalFetch; }
});
