import { getStore } from "@netlify/blobs";
import { getUser } from "@netlify/identity";
import type { Config, Context } from "@netlify/functions";

// Reviews of Deal Pro. Anyone can read them; only signed-in members can write one (one each, which
// they can change or delete), so every review comes from a real account. The admin can remove any.
const ADMIN_EMAIL = "jonahquartey584@gmail.com";
const MAX_TEXT = 1200;
const MAX_EDITS_PER_DAY = 10;
const ROLES = ["Deal sourcer", "Investor", "Landlord", "Rent-to-rent / SA operator", "Agent", "Other"];

type Review = { id: string; userId: string; name: string; role: string; rating: number; text: string; createdAt: string; updatedAt: string };

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const clean = (value: unknown, max: number) => String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
// Shown as "Jonah Q." so members' full names aren't published.
const shortName = (full: string) => {
  const parts = full.split(/\s+/).filter(Boolean);
  if (!parts.length) return "Deal Pro member";
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
};
const dayKey = () => new Date().toISOString().slice(0, 10);

export default async (request: Request, _context: Context) => {
  const store = getStore({ name: "deal-pro-reviews", consistency: "strong" });
  const user = await getUser().catch(() => null);
  const isAdmin = !!user && user.email?.toLowerCase() === ADMIN_EMAIL;

  if (request.method === "GET") {
    const { blobs } = await store.list({ prefix: "reviews/" });
    const all = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" }) as Promise<Review | null>))).filter((r): r is Review => !!r);
    all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const average = all.length ? Math.round((all.reduce((s, r) => s + r.rating, 0) / all.length) * 10) / 10 : 0;
    return json({
      signedIn: !!user,
      roles: ROLES,
      count: all.length,
      average,
      reviews: all.map(({ userId, ...r }) => ({ ...r, mine: !!user && userId === user.id, canDelete: !!user && (userId === user.id || isAdmin) })),
    });
  }

  if (!user) return json({ error: "Please sign in to leave a review." }, 401);

  if (request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const rating = Math.round(Number(body.rating));
    if (!(rating >= 1 && rating <= 5)) return json({ error: "Choose a star rating from 1 to 5." }, 400);
    const text = clean(body.text, MAX_TEXT);
    if (text.length < 10) return json({ error: "Write a few words about how you found Deal Pro." }, 400);
    const role = ROLES.includes(String(body.role)) ? String(body.role) : "";
    const editsKey = `edits/${user.id}/${dayKey()}`;
    const edits = Number(await store.get(editsKey)) || 0;
    if (!isAdmin && edits >= MAX_EDITS_PER_DAY) return json({ error: "You've changed your review a lot today. Please try again tomorrow." }, 429);
    const u = user as { name?: string; email?: string };
    const name = shortName(clean(body.name, 60) || clean(u.name, 80) || clean(u.email?.split("@")[0], 40));
    const key = `reviews/${user.id}`;
    const before = (await store.get(key, { type: "json" })) as Review | null;
    const now = new Date().toISOString();
    const review: Review = { id: before?.id || `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, userId: user.id, name, role, rating, text, createdAt: before?.createdAt || now, updatedAt: now };
    await store.setJSON(key, review);
    await store.set(editsKey, String(edits + 1));
    const { userId, ...shown } = review;
    return json({ ok: true, review: { ...shown, mine: true, canDelete: true } });
  }

  if (request.method === "DELETE") {
    const id = clean(new URL(request.url).searchParams.get("id"), 40);
    if (!id) return json({ error: "Missing review." }, 400);
    if (!isAdmin) {
      const own = (await store.get(`reviews/${user.id}`, { type: "json" })) as Review | null;
      if (!own || own.id !== id) return json({ error: "You can only delete your own review." }, 403);
      await store.delete(`reviews/${user.id}`);
      return json({ ok: true });
    }
    const { blobs } = await store.list({ prefix: "reviews/" });
    for (const b of blobs) {
      const r = (await store.get(b.key, { type: "json" })) as Review | null;
      if (r?.id === id) {
        await store.delete(b.key);
        return json({ ok: true });
      }
    }
    return json({ error: "That review has gone." }, 404);
  }

  return json({ error: "Not allowed" }, 405);
};

export const config: Config = { path: "/api/reviews", method: ["GET", "POST", "DELETE"] };
