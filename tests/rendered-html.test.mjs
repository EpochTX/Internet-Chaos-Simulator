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
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");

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
  assert.equal(response.headers.get("x-chaos-payload-kb"), "4");
  assert.equal(response.headers.get("cache-control"), "no-store, no-cache, must-revalidate");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(bytes.byteLength, 4096);
  assert.match(new TextDecoder().decode(bytes.subarray(0, 54)), /^internet-chaos-simulator::the-packet-is-still-alive::/);
});

test("clamps oversized, undersized, empty, and non-numeric chaos payloads and supports HEAD", async () => {
  const oversized = await worker.fetch(
    new Request("http://localhost/api/chaos?kb=99999"),
    env,
    context,
  );
  assert.equal(oversized.headers.get("content-length"), String(256 * 1024));
  assert.equal((await oversized.arrayBuffer()).byteLength, 256 * 1024);

  const undersized = await worker.fetch(
    new Request("http://localhost/api/chaos?kb=0"),
    env,
    context,
  );
  assert.equal(undersized.headers.get("content-length"), "1024");
  assert.equal((await undersized.arrayBuffer()).byteLength, 1024);

  for (const query of ["", "?kb=", "?kb=%20", "?kb=not-a-number"]) {
    const defaulted = await worker.fetch(
      new Request(`http://localhost/api/chaos${query}`),
      env,
      context,
    );
    assert.equal(defaulted.status, 200);
    assert.equal(defaulted.headers.get("x-chaos-payload-kb"), "32");
    assert.equal((await defaulted.arrayBuffer()).byteLength, 32 * 1024);
  }

  const head = await worker.fetch(
    new Request("http://localhost/api/chaos?kb=16", { method: "HEAD" }),
    env,
    context,
  );
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(16 * 1024));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
});

test("rejects external, protocol-relative, disallowed-width, and SVG image optimization requests", async () => {
  const envWithSvg = {
    ASSETS: {
      fetch: async (req) => {
        const pathname = new URL(req.url).pathname;
        if (pathname === "/favicon.svg") {
          return new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", {
            status: 200,
            headers: { "content-type": "image/svg+xml" },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    },
  };

  for (const badQuery of [
    "?url=//evil.example/og.jpg&w=640&q=75",
    "?url=https://evil.example/og.jpg&w=640&q=75",
    "?url=/og.jpg&w=99999&q=75",
    "?url=/favicon.svg&w=640&q=75",
  ]) {
    const res = await worker.fetch(
      new Request(`http://localhost/_vinext/image${badQuery}`),
      envWithSvg,
      context,
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  }
});
