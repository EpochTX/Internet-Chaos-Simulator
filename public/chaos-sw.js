/* Internet Chaos Simulator — deliberately intercepts same-origin GET/HEAD /api/chaos only. */

const STATE_CACHE_NAME = "internet-chaos-simulator-state-v1";
const STATE_CACHE_KEY = "/__chaos_sw_state__";

let chaos = {
  latencyMs: 500,
  packetLoss: 30,
  bandwidthKbps: 128,
  dnsDown: false,
  failureRate: 12,
};

let hydrated = false;
let hydratingPromise = null;

function sanitizeConfig(next, fallback) {
  const source = typeof next === "object" && next !== null ? next : {};
  return {
    latencyMs: clamp(source.latencyMs, 0, 2_000, fallback.latencyMs),
    packetLoss: clamp(source.packetLoss, 0, 80, fallback.packetLoss),
    bandwidthKbps: clamp(source.bandwidthKbps, 32, 100_000, fallback.bandwidthKbps),
    dnsDown: typeof source.dnsDown === "boolean" ? source.dnsDown : fallback.dnsDown,
    failureRate: clamp(source.failureRate, 0, 60, fallback.failureRate),
  };
}

async function persistConfig(snapshot) {
  if (typeof caches === "undefined") return;
  try {
    const cache = await caches.open(STATE_CACHE_NAME);
    await cache.put(
      new Request(new URL(STATE_CACHE_KEY, self.location.origin).href),
      new Response(JSON.stringify(snapshot), {
        headers: { "content-type": "application/json" },
      }),
    );
  } catch {
    // Cache storage may be unavailable in restricted contexts; in-memory state remains active.
  }
}

async function ensureHydrated() {
  if (hydrated) return;
  if (hydratingPromise) {
    await hydratingPromise;
    return;
  }
  hydratingPromise = (async () => {
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(STATE_CACHE_NAME);
        const stored = await cache.match(
          new Request(new URL(STATE_CACHE_KEY, self.location.origin).href),
        );
        if (stored && !hydrated) {
          const parsed = await stored.json();
          if (!hydrated) {
            chaos = sanitizeConfig(parsed, chaos);
          }
        }
      } catch {
        // Ignore corrupted or inaccessible cache state.
      }
    }
    hydrated = true;
  })();
  await hydratingPromise;
}

function isTrustedMessageEvent(event) {
  if (event.origin && event.origin !== self.location.origin) {
    return false;
  }
  const sourceUrl = event.source && "url" in event.source ? event.source.url : "";
  if (sourceUrl) {
    try {
      if (new URL(sourceUrl).origin !== self.location.origin) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  if (!isTrustedMessageEvent(event)) return;
  const data = event.data;
  if (typeof data !== "object" || data === null) return;

  if (data.type === "CHAOS_CLAIM") {
    event.waitUntil?.(self.clients.claim());
    return;
  }

  if (data.type !== "CHAOS_CONFIG") return;
  hydrated = true;
  chaos = sanitizeConfig(data.config, chaos);
  event.waitUntil?.(persistConfig(chaos));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" && request.method !== "HEAD") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin || url.pathname !== "/api/chaos") return;

  const rawId = url.searchParams.get("id");
  const requestId =
    typeof rawId === "string" && rawId.length > 0 && rawId.length <= 128 ? rawId : null;
  event.respondWith(torture(request, requestId, event.clientId || ""));
});

async function torture(request, requestId, clientId) {
  await ensureHydrated();
  const snapshot = { ...chaos };
  const signal = request.signal;

  if (signal?.aborted) {
    return Response.error();
  }

  const jitter = snapshot.latencyMs * 0.25;
  const wait = Math.max(
    0,
    Math.round(snapshot.latencyMs + (Math.random() * 2 - 1) * jitter),
  );
  const abortedDuringWait = await sleep(wait, signal);
  if (abortedDuringWait || signal?.aborted) {
    return Response.error();
  }

  if (snapshot.dnsDown) {
    await reportFailure(requestId, "dns-down", clientId);
    return Response.error();
  }

  if (roll(snapshot.packetLoss)) {
    await reportFailure(requestId, "packet-loss", clientId);
    return Response.error();
  }

  if (roll(snapshot.failureRate)) {
    return new Response(
      request.method === "HEAD"
        ? null
        : JSON.stringify({
            error: "CHAOS_RANDOM_FAILURE",
            message: "The simulator deliberately dropped this request.",
          }),
      {
        status: 503,
        headers: {
          "cache-control": "no-store",
          "content-type": "application/json; charset=utf-8",
          "retry-after": "2",
          "x-chaos-failure": "random-failure",
        },
      },
    );
  }

  const response = await fetch(request);
  if (request.method === "HEAD") {
    return response;
  }
  return throttle(response, snapshot.bandwidthKbps, signal);
}

async function throttle(response, kbps, signal) {
  if (!response.body || kbps >= 50_000) return response;

  const payload = new Uint8Array(await response.arrayBuffer());
  const bytesPerSecond = Math.max(1, (kbps * 1_000) / 8);
  const chunkSize = Math.max(256, Math.floor(bytesPerSecond / 10));
  const headers = new Headers(response.headers);
  // fetch() already decoded any upstream Content-Encoding when reading arrayBuffer().
  headers.delete("content-encoding");
  headers.set("content-length", String(payload.byteLength));
  headers.set("x-chaos-bandwidth-kbps", String(kbps));

  let offset = 0;
  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const cleanup = () => {
    signal?.removeEventListener("abort", onAbort);
  };

  const body = new ReadableStream({
    async pull(controller) {
      if (cancelled || signal?.aborted) {
        cleanup();
        try {
          controller.close();
        } catch {
          // Stream already closed or canceled.
        }
        return;
      }

      if (offset > 0) {
        const aborted = await sleep(100, signal);
        if (cancelled || aborted || signal?.aborted) {
          cleanup();
          try {
            controller.close();
          } catch {
            // Stream already closed or canceled.
          }
          return;
        }
      }

      if (offset >= payload.byteLength) {
        cleanup();
        controller.close();
        return;
      }

      const end = Math.min(payload.byteLength, offset + chunkSize);
      controller.enqueue(payload.subarray(offset, end));
      offset = end;

      if (offset >= payload.byteLength) {
        cleanup();
        controller.close();
      }
    },
    cancel() {
      cancelled = true;
      cleanup();
    },
  });

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function reportFailure(requestId, reason, clientId) {
  if (!requestId) return;
  const payload = { type: "CHAOS_FAILURE", requestId, reason };

  if (clientId && typeof self.clients.get === "function") {
    const target = await self.clients.get(clientId);
    if (target) {
      target.postMessage(payload);
      return;
    }
  }

  const clients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: false,
  });
  for (const client of clients) {
    client.postMessage(payload);
  }
}

function roll(percent) {
  return Math.random() * 100 < percent;
}

function clamp(value, min, max, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve(Boolean(signal?.aborted));
  if (signal?.aborted) return Promise.resolve(true);

  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
