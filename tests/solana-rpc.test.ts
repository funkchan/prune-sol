import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { mock, test } from "node:test";
import { Connection, PublicKey } from "@solana/web3.js";
import { fetchWalletHistory } from "../src/lib/solana-history.ts";

test("Solana RPC client handles single and batch requests with the jayson override", async () => {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { body += chunk; });
    request.on("end", () => {
      const input: { id: string; method: string } | { id: string; method: string }[] = JSON.parse(body);
      const reply = (rpc: { id: string; method: string }) => {
        methods.push(rpc.method);
        const result = rpc.method === "getTokenAccountsByOwner" ? { context: { slot: 1 }, value: [] }
          : rpc.method === "getSignaturesForAddress" ? [] : null;
        return { jsonrpc: "2.0", id: rpc.id, result };
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(Array.isArray(input) ? input.map(reply) : reply(input)));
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
    const transactions = await connection.getParsedTransactions(["signature-1", "signature-2"], { maxSupportedTransactionVersion: 0 });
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
  mock.method(Connection.prototype, "getParsedTransactions", async (signatures: string[]) => signatures.map(() => null));
  try {
    const history = await fetchWalletHistory(owner.toBase58(), "test-key");
    assert.equal(history.signaturesChecked, 2);
    assert.equal(history.missingTransactions, 2);
    assert.equal(history.balances[account.toBase58()].quantity, 2);
    assert.equal(history.balances["native:SOL"].quantity, 1);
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
