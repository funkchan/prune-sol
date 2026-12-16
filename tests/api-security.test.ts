import { strict as assert } from "node:assert";
import { test } from "node:test";
import { acquireScanSlot, getCachedScan, rateLimitResponse, readJsonBody, releaseScanSlot, setCachedScan, validatePostRequest } from "../src/lib/api-security.ts";

function request(ip = "192.0.2.1", origin = "https://prune.example", contentType = "application/json") {
  return new Request("https://prune.example/api/scan", {
    method: "POST",
    headers: { "cf-connecting-ip": ip, origin, "content-type": contentType },
  });
}

test("API guard requires JSON and a same-origin Origin", () => {
  assert.equal(validatePostRequest(request(), 100), null);
  assert.equal(validatePostRequest(request("192.0.2.2", "https://evil.example"), 100)?.status, 403);
  assert.equal(validatePostRequest(request("192.0.2.2", "https://prune.example", "text/plain"), 100)?.status, 415);
  assert.equal(validatePostRequest(new Request("https://prune.example/api/scan", {
    method: "POST", headers: { origin: "https://prune.example", "content-type": "application/json", "content-length": "101" },
  }), 100)?.status, 413);
  assert.equal(validatePostRequest(new Request("https://prune.example/api/scan", {
    method: "POST", headers: { "content-type": "application/json" },
  }), 100)?.status, 403);
  assert.equal(validatePostRequest(new Request("http://internal-proxy/api/scan", {
    method: "POST",
    headers: { host: "internal-proxy", "x-forwarded-host": "prune.example", "x-forwarded-proto": "https", origin: "https://prune.example", "content-type": "application/json" },
  }), 100), null);
});

test("JSON request reader enforces a streaming body limit", async () => {
  const normal = await readJsonBody(new Request("https://prune.example/api/scan", { method: "POST", body: "{\"ok\":true}" }), 20);
  assert.deepEqual(normal, { value: { ok: true } });
  const oversized = await readJsonBody(new Request("https://prune.example/api/scan", { method: "POST", body: "123456" }), 5);
  assert.equal("response" in oversized && oversized.response.status, 413);
});

test("rate limits are per IP and scoped globally by endpoint", () => {
  const endpoint = `test-rate-${Date.now()}`;
  for (let count = 0; count < 5; count++) {
    assert.equal(rateLimitResponse(request(), endpoint, { perIp: 5, global: 20 }, 1_000_000), null);
  }
  assert.equal(rateLimitResponse(request(), endpoint, { perIp: 5, global: 20 }, 1_000_001)?.status, 429);
  assert.equal(rateLimitResponse(request("192.0.2.3"), endpoint, { perIp: 5, global: 20 }, 1_000_002), null);
});

test("Cloudflare client IP takes priority over forwarded addresses", () => {
  const endpoint = `test-cloudflare-rate-${Date.now()}`;
  const limit = { perIp: 5, global: 20 };
  const fromCloudflare = (forwardedFor: string) => new Request("https://prune.example/api/scan", {
    method: "POST",
    headers: {
      "cf-connecting-ip": "192.0.2.10",
      "x-forwarded-for": forwardedFor,
      "x-real-ip": "192.0.2.99",
      origin: "https://prune.example",
      "content-type": "application/json",
    },
  });
  for (let count = 0; count < 5; count++) {
    assert.equal(rateLimitResponse(fromCloudflare(`198.51.100.${count}, 203.0.113.${count}`), endpoint, limit, 2_000_000), null);
  }
  assert.equal(rateLimitResponse(fromCloudflare("198.51.100.10, 203.0.113.10"), endpoint, limit, 2_000_001)?.status, 429);
});

test("rightmost forwarded address is used when Cloudflare's header is absent", () => {
  const endpoint = `test-forwarded-rate-${Date.now()}`;
  const limit = { perIp: 5, global: 20 };
  const fromProxy = (forwardedFor: string) => new Request("https://prune.example/api/scan", {
    method: "POST",
    headers: { "x-forwarded-for": forwardedFor, origin: "https://prune.example", "content-type": "application/json" },
  });
  for (let count = 0; count < 5; count++) {
    assert.equal(rateLimitResponse(fromProxy(`198.51.100.${count}, 203.0.113.10`), endpoint, limit, 3_000_000), null);
  }
  assert.equal(rateLimitResponse(fromProxy("198.51.100.10, 203.0.113.10"), endpoint, limit, 3_000_001)?.status, 429);
  assert.equal(rateLimitResponse(fromProxy("198.51.100.10, 203.0.113.11"), endpoint, limit, 3_000_002), null);
});

test("scan cache expires and only two scan slots can run concurrently", () => {
  const key = `test-cache-${Date.now()}`;
  setCachedScan(key, { ok: true }, 5_000);
  assert.deepEqual(getCachedScan(key, 5_001), { ok: true });
  assert.equal(getCachedScan(key, 605_000), undefined);
  assert.equal(acquireScanSlot(), true);
  assert.equal(acquireScanSlot(), true);
  assert.equal(acquireScanSlot(), false);
  releaseScanSlot();
  assert.equal(acquireScanSlot(), true);
  releaseScanSlot();
  releaseScanSlot();
});
