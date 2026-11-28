import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const swPath = new URL("../public/chaos-sw.js", import.meta.url);
const swSource = await readFile(swPath, "utf8");

function createSwHarness({ sharedCaches, upstreamFetch } = {}) {
  const listeners = new Map();
  const windowClients = new Map();
  const cacheBuckets = sharedCaches ?? new Map();

  const cachesMock = {
    async open(name) {
      if (!cacheBuckets.has(name)) {
        cacheBuckets.set(name, new Map());
      }
      const bucket = cacheBuckets.get(name);
      return {
        async put(req, res) {
          const key = typeof req === "string" ? req : req.url;
          bucket.set(key, res.clone());
        },
        async match(req) {
          const key = typeof req === "string" ? req : req.url;
          const hit = bucket.get(key);
          return hit ? hit.clone() : undefined;
        },
      };
    },
  };

  const selfObj = {
    location: new URL("https://sim.example/chaos-sw.js"),
    skipWaitingCalled: false,
    claimCalled: 0,
    skipWaiting() {
      this.skipWaitingCalled = true;
    },
    addEventListener(type, handler) {
      listeners.set(type, handler);
    },
    clients: {
      async claim() {
        selfObj.claimCalled += 1;
      },
      async get(id) {
        return windowClients.get(id) ?? undefined;
      },
      async matchAll() {
        return [...windowClients.values()];
      },
    },
  };

  const context = vm.createContext({
    self: selfObj,
    caches: cachesMock,
    URL,
    Request,
    Response,
    Headers,
    ReadableStream,
    Uint8Array,
    Math,
    Number,
    Boolean,
    String,
    Promise,
    JSON,
    setTimeout,
    clearTimeout,
    fetch:
      upstreamFetch ??
      (async () =>
        new Response(new Uint8Array(1024).fill(65), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-encoding": "br",
            "content-length": "99",
          },
        })),
  });

  vm.runInContext(swSource, context, { filename: "chaos-sw.js" });

  return {
    selfObj,
    cacheBuckets,
    addClient(id) {
      const messages = [];
      windowClients.set(id, {
        id,
        url: "https://sim.example/",
        postMessage(msg) {
          messages.push(structuredClone(msg));
        },
      });
      return messages;
    },
    async dispatchMessage(event) {
      const pending = [];
      listeners.get("message")?.({
        ...event,
        waitUntil(p) {
          pending.push(p);
        },
      });
      await Promise.all(pending);
    },
    dispatchFetch(request, clientId = "tab-1") {
      let responsePromise = null;
      listeners.get("fetch")?.({
        request,
        clientId,
        respondWith(p) {
          responsePromise = p;
        },
      });
      return responsePromise;
    },
  };
}

test("Service Worker ignores cross-origin, non-chaos paths, and non-GET/HEAD methods", () => {
  const sw = createSwHarness();

  assert.equal(sw.dispatchFetch(new Request("https://evil.example/api/chaos?kb=4")), null);
  assert.equal(sw.dispatchFetch(new Request("https://sim.example/")), null);
  assert.equal(sw.dispatchFetch(new Request("https://sim.example/api/other")), null);
  assert.equal(
    sw.dispatchFetch(new Request("https://sim.example/api/chaos", { method: "POST" })),
    null,
  );
});

test("Service Worker validates message origin, preserves dnsDown on partial updates, and targets failure reports by clientId", async () => {
  const sharedCaches = new Map();
  const sw = createSwHarness({ sharedCaches });
  const tab1Messages = sw.addClient("tab-1");
  const tab2Messages = sw.addClient("tab-2");

  // Untrusted cross-origin message must be ignored.
  await sw.dispatchMessage({
    origin: "https://evil.example",
    data: {
      type: "CHAOS_CONFIG",
      config: { latencyMs: 0, packetLoss: 0, failureRate: 0, dnsDown: true },
    },
  });

  // Trusted message sets dnsDown=true with zero latency.
  await sw.dispatchMessage({
    origin: "https://sim.example",
    source: { url: "https://sim.example/" },
    data: {
      type: "CHAOS_CONFIG",
      config: { latencyMs: 0, packetLoss: 0, failureRate: 0, dnsDown: true, bandwidthKbps: 100_000 },
    },
  });

  // Partial update omitting dnsDown must preserve dnsDown=true.
  await sw.dispatchMessage({
    origin: "https://sim.example",
    data: {
      type: "CHAOS_CONFIG",
      config: { latencyMs: 0 },
    },
  });

  const errorResponse = await sw.dispatchFetch(
    new Request("https://sim.example/api/chaos?kb=4&id=req-42"),
    "tab-1",
  );
  assert.ok(errorResponse);
  assert.equal(errorResponse.type, "error");
  assert.equal(tab1Messages.length, 1);
  assert.deepEqual(tab1Messages[0], {
    type: "CHAOS_FAILURE",
    requestId: "req-42",
    reason: "dns-down",
  });
  // Tab 2 must NOT receive Tab 1's failure notification.
  assert.equal(tab2Messages.length, 0);

  // Fresh SW instance wakes up after idle termination and hydrates persisted state from Cache Storage.
  const wokenSw = createSwHarness({ sharedCaches });
  const wokenTabMessages = wokenSw.addClient("tab-1");
  const wokenRes = await wokenSw.dispatchFetch(
    new Request("https://sim.example/api/chaos?kb=4&id=req-43"),
    "tab-1",
  );
  assert.equal(wokenRes.type, "error");
  assert.equal(wokenTabMessages.length, 1);
  assert.equal(wokenTabMessages[0].reason, "dns-down");
});

test("Service Worker throttles streams, strips Content-Encoding, and aborts cleanly mid-stream", async () => {
  const sw = createSwHarness();

  await sw.dispatchMessage({
    origin: "https://sim.example",
    data: {
      type: "CHAOS_CONFIG",
      config: {
        latencyMs: 0,
        packetLoss: 0,
        failureRate: 0,
        dnsDown: false,
        bandwidthKbps: 64,
      },
    },
  });

  const fullRes = await sw.dispatchFetch(
    new Request("https://sim.example/api/chaos?kb=1&id=req-ok"),
  );
  assert.equal(fullRes.status, 200);
  assert.equal(fullRes.headers.get("content-encoding"), null);
  assert.equal(fullRes.headers.get("content-length"), "1024");
  assert.equal(fullRes.headers.get("x-chaos-bandwidth-kbps"), "64");
  assert.equal((await fullRes.arrayBuffer()).byteLength, 1024);

  // Mid-stream abort must settle cleanly without throwing unhandled errors.
  const abortController = new AbortController();
  const abortedRes = await sw.dispatchFetch(
    new Request("https://sim.example/api/chaos?kb=1&id=req-abort", {
      signal: abortController.signal,
    }),
  );
  const reader = abortedRes.body.getReader();
  const firstChunk = await reader.read();
  assert.equal(firstChunk.done, false);
  abortController.abort();
  await reader.cancel();

  // Random 503 failure path (deterministic via Math.random stub).
  const deterministicSw = createSwHarness({
    sharedCaches: new Map([
      [
        "internet-chaos-simulator-state-v1",
        new Map([
          [
            "https://sim.example/__chaos_sw_state__",
            new Response(
              JSON.stringify({
                latencyMs: 0,
                packetLoss: 0,
                failureRate: 60,
                dnsDown: false,
                bandwidthKbps: 100_000,
              }),
            ),
          ],
        ]),
      ],
    ]),
  });
  // Override Math.random in a dedicated harness check:
  await sw.dispatchMessage({
    origin: "https://sim.example",
    data: {
      type: "CHAOS_CONFIG",
      config: {
        latencyMs: 0,
        packetLoss: 0,
        failureRate: 60,
        dnsDown: false,
        bandwidthKbps: 100_000,
      },
    },
  });
  const origRandom = Math.random;
  Math.random = () => 0.1;
  try {
    const r = await deterministicSw.dispatchFetch(
      new Request("https://sim.example/api/chaos?kb=1&id=r-503"),
    );
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("x-chaos-failure"), "random-failure");
    assert.equal(r.headers.get("cache-control"), "no-store");

    const head503 = await sw.dispatchFetch(
      new Request("https://sim.example/api/chaos?kb=1&id=r-head", { method: "HEAD" }),
    );
    assert.equal(head503.status, 503);
    assert.equal((await head503.arrayBuffer()).byteLength, 0);
  } finally {
    Math.random = origRandom;
  }
});
