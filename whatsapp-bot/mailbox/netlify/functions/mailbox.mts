// WhatsApp mailbox for the bot. Meta (or 360dialog) calls /wa with every new message; the bot on
// your Mac collects them from /inbox and removes them once handled. Messages wait here while the
// Mac is off, so nothing is lost.
//
// Settings (Netlify → Site configuration → Environment variables):
//   BOT_KEY       a long random password the bot uses to read the mailbox (required)
//   VERIFY_TOKEN  any word; type the same one into Meta when you add the webhook (Meta only)
//   APP_SECRET    your Meta app's secret, so only Meta can post here (Meta)
//   WEBHOOK_KEY   a long random word added to the webhook address as ?key=… (360dialog)
import { getStore } from "@netlify/blobs";

const store = () => getStore({ name: "wa-inbox", consistency: "strong" });
const env = (k: string) => (globalThis as any).Netlify?.env?.get(k) ?? process.env[k] ?? "";
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

function same(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function signatureOk(raw: string, header: string | null) {
  const secret = env("APP_SECRET");
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  return same(hex, header.slice(7));
}

const botAuthorised = (req: Request) => same(req.headers.get("authorization") || "", `Bearer ${env("BOT_KEY")}`) && env("BOT_KEY").length >= 24;

export default async (req: Request) => {
  const url = new URL(req.url);

  // Meta checks the webhook address once when you add it.
  if (url.pathname === "/wa" && req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && same(url.searchParams.get("hub.verify_token") || "", env("VERIFY_TOKEN"));
    return ok ? new Response(url.searchParams.get("hub.challenge") || "", { status: 200 }) : new Response("Forbidden", { status: 403 });
  }

  // A new message (or delivery update) from WhatsApp.
  if (url.pathname === "/wa" && req.method === "POST") {
    const raw = await req.text();
    if (raw.length > 2_000_000) return new Response("Too large", { status: 413 });
    const fromMeta = await signatureOk(raw, req.headers.get("x-hub-signature-256"));
    const fromProvider = same(url.searchParams.get("key") || "", env("WEBHOOK_KEY")) && env("WEBHOOK_KEY").length >= 24;
    if (!fromMeta && !fromProvider) return new Response("Forbidden", { status: 403 });
    try {
      const body = JSON.parse(raw);
      // Delivery/read receipts aren't needed by the bot: only keep messages and your own phone-app sends.
      const useful = JSON.stringify(body).match(/"(messages|message_echoes)"\s*:/);
      if (!useful) return new Response("ok");
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }
    const key = `${Date.now().toString().padStart(15, "0")}-${crypto.randomUUID().slice(0, 8)}`;
    await store().set(key, raw);
    return new Response("ok");
  }

  // The bot collects waiting messages, oldest first.
  if (url.pathname === "/inbox" && req.method === "GET") {
    if (!botAuthorised(req)) return json({ error: "Forbidden" }, 403);
    const { blobs } = await store().list();
    const keys = blobs.map((b) => b.key).sort().slice(0, 100);
    const items = [];
    for (const key of keys) items.push({ key, body: await store().get(key) });
    return json({ items });
  }

  // …and removes them once handled.
  if (url.pathname === "/inbox/done" && req.method === "POST") {
    if (!botAuthorised(req)) return json({ error: "Forbidden" }, 403);
    const { keys } = await req.json().catch(() => ({ keys: [] }));
    for (const key of (Array.isArray(keys) ? keys : []).slice(0, 200)) if (/^\d{15}-[0-9a-f]{8}$/.test(String(key))) await store().delete(String(key));
    return json({ ok: true });
  }

  return new Response("Not found", { status: 404 });
};

export const config = { path: ["/wa", "/inbox", "/inbox/done"] };
