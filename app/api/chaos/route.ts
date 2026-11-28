export const dynamic = "force-dynamic";

const DEFAULT_KB = 32;
const MIN_KB = 1;
const MAX_KB = 256;

const PATTERN = new TextEncoder().encode(
  "internet-chaos-simulator::the-packet-is-still-alive::",
);

const MASTER_PAYLOAD = (() => {
  const buffer = new Uint8Array(MAX_KB * 1_024);
  for (let offset = 0; offset < buffer.byteLength; offset += PATTERN.byteLength) {
    buffer.set(
      PATTERN.subarray(0, Math.min(PATTERN.byteLength, buffer.byteLength - offset)),
      offset,
    );
  }
  return buffer;
})();

function resolveSizeKb(url: URL): number {
  const raw = url.searchParams.get("kb");
  if (raw === null || raw.trim() === "") return DEFAULT_KB;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_KB;
  return Math.min(MAX_KB, Math.max(MIN_KB, Math.round(parsed)));
}

function buildChaosHeaders(sizeKb: number, sizeBytes: number): HeadersInit {
  return {
    "cache-control": "no-store, no-cache, must-revalidate",
    "content-length": String(sizeBytes),
    "content-type": "application/octet-stream",
    "x-chaos-payload-kb": String(sizeKb),
    "x-content-type-options": "nosniff",
  };
}

export async function GET(request: Request) {
  const sizeKb = resolveSizeKb(new URL(request.url));
  const sizeBytes = sizeKb * 1_024;

  return new Response(MASTER_PAYLOAD.subarray(0, sizeBytes), {
    status: 200,
    headers: buildChaosHeaders(sizeKb, sizeBytes),
  });
}

export async function HEAD(request: Request) {
  const sizeKb = resolveSizeKb(new URL(request.url));
  const sizeBytes = sizeKb * 1_024;

  return new Response(null, {
    status: 200,
    headers: buildChaosHeaders(sizeKb, sizeBytes),
  });
}
