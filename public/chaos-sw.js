/* Internet Chaos Simulator — deliberately intercepts /api/chaos only. */

let chaos = {
  latencyMs: 500,
  packetLoss: 30,
  bandwidthKbps: 128,
  dnsDown: false,
  failureRate: 12,
};

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CHAOS_CONFIG") return;
  const next = event.data.config ?? {};
  chaos = {
    latencyMs: clamp(next.latencyMs, 0, 2_000, chaos.latencyMs),
    packetLoss: clamp(next.packetLoss, 0, 80, chaos.packetLoss),
    bandwidthKbps: clamp(next.bandwidthKbps, 32, 100_000, chaos.bandwidthKbps),
    dnsDown: Boolean(next.dnsDown),
    failureRate: clamp(next.failureRate, 0, 60, chaos.failureRate),
  };
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname !== "/api/chaos") return;
  event.respondWith(torture(event.request, url.searchParams.get("id")));
});

async function torture(request, requestId) {
  const snapshot = { ...chaos };
  const jitter = snapshot.latencyMs * 0.25;
  const wait = Math.max(
    0,
    Math.round(snapshot.latencyMs + (Math.random() * 2 - 1) * jitter),
  );
  await sleep(wait);

  if (snapshot.dnsDown) {
    await reportFailure(requestId, "dns-down");
    return Response.error();
  }

  if (roll(snapshot.packetLoss)) {
    await reportFailure(requestId, "packet-loss");
    return Response.error();
  }

  if (roll(snapshot.failureRate)) {
    return new Response(
      JSON.stringify({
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
  return throttle(response, snapshot.bandwidthKbps);
}

async function throttle(response, kbps) {
  if (!response.body || kbps >= 50_000) return response;

  const payload = new Uint8Array(await response.arrayBuffer());
  const bytesPerSecond = Math.max(1, (kbps * 1_000) / 8);
  const chunkSize = Math.max(256, Math.floor(bytesPerSecond / 10));
  const headers = new Headers(response.headers);
  headers.set("x-chaos-bandwidth-kbps", String(kbps));

  const body = new ReadableStream({
    async start(controller) {
      for (let offset = 0; offset < payload.length; offset += chunkSize) {
        controller.enqueue(payload.slice(offset, offset + chunkSize));
        if (offset + chunkSize < payload.length) await sleep(100);
      }
      controller.close();
    },
  });

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function reportFailure(requestId, reason) {
  const clients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of clients) {
    client.postMessage({ type: "CHAOS_FAILURE", requestId, reason });
  }
}

function roll(percent) {
  return Math.random() * 100 < percent;
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
