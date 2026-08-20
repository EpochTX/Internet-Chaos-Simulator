export const dynamic = "force-dynamic";

const PATTERN = new TextEncoder().encode(
  "internet-chaos-simulator::the-packet-is-still-alive::",
);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requestedKb = Number(url.searchParams.get("kb") ?? "32");
  const sizeKb = Number.isFinite(requestedKb)
    ? Math.min(256, Math.max(1, Math.round(requestedKb)))
    : 32;
  const sizeBytes = sizeKb * 1_024;
  const payload = new Uint8Array(sizeBytes);

  for (let offset = 0; offset < sizeBytes; offset += PATTERN.length) {
    payload.set(PATTERN.subarray(0, Math.min(PATTERN.length, sizeBytes - offset)), offset);
  }

  return new Response(payload, {
    status: 200,
    headers: {
      "cache-control": "no-store, no-cache, must-revalidate",
      "content-length": String(sizeBytes),
      "content-type": "application/octet-stream",
      "x-chaos-payload-kb": String(sizeKb),
      "x-content-type-options": "nosniff",
    },
  });
}
