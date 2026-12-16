const WINDOW_MS = 60_000;
const ipRequests = new Map<string, number[]>();
const globalRequests = new Map<string, number[]>();

interface RateLimit {
  perIp: number;
  global: number;
}

export function rateLimitResponse(request: Request, endpoint: string, limit: RateLimit, now = Date.now()): Response | null {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").map((address) => address.trim()).filter(Boolean).pop();
  const ip = request.headers.get("cf-connecting-ip")?.trim() || forwarded || "unknown";
  const ipKey = `${endpoint}:${ip}`;
  const ipEvents = (ipRequests.get(ipKey) ?? []).filter((timestamp) => now - timestamp < WINDOW_MS);
  const allEvents = (globalRequests.get(endpoint) ?? []).filter((timestamp) => now - timestamp < WINDOW_MS);
  const limitedByIp = ipEvents.length >= limit.perIp;
  const limitedGlobally = allEvents.length >= limit.global;

  for (const [key, timestamps] of ipRequests) {
    if (!timestamps.length || now - timestamps[timestamps.length - 1] >= WINDOW_MS) ipRequests.delete(key);
  }
  for (const [key, timestamps] of globalRequests) {
    if (!timestamps.length || now - timestamps[timestamps.length - 1] >= WINDOW_MS) globalRequests.delete(key);
  }

  if (limitedByIp || limitedGlobally) {
    const firstLimitedEvent = Math.min(
      limitedByIp ? ipEvents[0] : Number.POSITIVE_INFINITY,
      limitedGlobally ? allEvents[0] : Number.POSITIVE_INFINITY,
    );
    const retryAfter = Math.max(1, Math.ceil((firstLimitedEvent + WINDOW_MS - now) / 1000));
    return Response.json({ error: "Too many requests. Please retry shortly." }, {
      status: 429,
      headers: { "Retry-After": String(retryAfter), "Cache-Control": "no-store" },
    });
  }
  ipEvents.push(now);
  allEvents.push(now);
  ipRequests.set(ipKey, ipEvents);
  globalRequests.set(endpoint, allEvents);
  return null;
}

export function validatePostRequest(request: Request, maxBodyBytes: number): Response | null {
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return Response.json({ error: "Content-Type must be application/json." }, { status: 415 });
  }

  const origin = request.headers.get("origin");
  let sameOrigin = false;
  try {
    const requestUrl = new URL(request.url);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0].trim();
    const host = forwardedHost || request.headers.get("host") || requestUrl.host;
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
    const protocol = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : requestUrl.protocol.slice(0, -1);
    sameOrigin = Boolean(origin && new URL(origin).origin === new URL(`${protocol}://${host}`).origin);
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin) {
    return Response.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
    return Response.json({ error: "Request body is too large." }, { status: 413 });
  }
  return null;
}

export async function readJsonBody(request: Request, maxBodyBytes: number): Promise<{ value: unknown } | { response: Response }> {
  if (!request.body) return { response: Response.json({ error: "Request body is required." }, { status: 400 }) };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBodyBytes) {
        await reader.cancel();
        return { response: Response.json({ error: "Request body is too large." }, { status: 413 }) };
      }
      chunks.push(value);
    }
  } catch {
    return { response: Response.json({ error: "Unable to read request body." }, { status: 400 }) };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { value: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
  } catch {
    return { response: Response.json({ error: "Invalid JSON request." }, { status: 400 }) };
  }
}

const scanCache = new Map<string, { expiresAt: number; value: unknown }>();
let activeScans = 0;

export function getCachedScan(key: string, now = Date.now()): unknown | undefined {
  const entry = scanCache.get(key);
  if (!entry || entry.expiresAt <= now) {
    scanCache.delete(key);
    return undefined;
  }
  return entry.value;
}

export function setCachedScan(key: string, value: unknown, now = Date.now()): void {
  if (scanCache.size >= 1000) {
    const oldest = scanCache.keys().next().value;
    if (oldest) scanCache.delete(oldest);
  }
  scanCache.set(key, { value, expiresAt: now + 10 * 60_000 });
}

export function acquireScanSlot(): boolean {
  if (activeScans >= 2) return false;
  activeScans++;
  return true;
}

export function releaseScanSlot(): void {
  activeScans = Math.max(0, activeScans - 1);
}
