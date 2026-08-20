import assert from "node:assert/strict";
import test from "node:test";

const workerUrl = new URL("../dist/server/index.js", import.meta.url);
workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
const { default: worker } = await import(workerUrl.href);

const env = {
  ASSETS: {
    fetch: async () => new Response("Not found", { status: 404 }),
  },
};

const context = {
  waitUntil() {},
  passThroughOnException() {},
};

test("renders the finished simulator shell and metadata", async () => {
  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    env,
    context,
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Internet Chaos Simulator<\/title>/i);
  assert.match(html, /把网络调烂/);
  assert.match(html, /网络受苦指数/);
  assert.doesNotMatch(html, /codex-preview/i);
  assert.doesNotMatch(html, /Starter Project/i);
});

test("serves an exact-size, uncached chaos payload", async () => {
  const response = await worker.fetch(
    new Request("http://localhost/api/chaos?kb=4"),
    env,
    context,
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), "4096");
  assert.equal(response.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
  assert.equal((await response.arrayBuffer()).byteLength, 4096);
});

test("clamps oversized chaos payloads", async () => {
  const response = await worker.fetch(
    new Request("http://localhost/api/chaos?kb=99999"),
    env,
    context,
  );

  assert.equal(response.headers.get("content-length"), String(256 * 1024));
  assert.equal((await response.arrayBuffer()).byteLength, 256 * 1024);
});
