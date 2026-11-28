// Facebook group posting assistant: the groups you post in, what kind of group each is, its rules,
// and when you last posted. The bot writes a fresh post for each group; you paste and post it.
// (Facebook doesn't allow automated posting in groups, so nothing is posted for you.)
import fs from 'node:fs';

export const GROUP_TYPES = {
  hmo: { label: 'HMO investors', angle: 'HMO deals: room counts, licensing status, Article 4 checks, yields per room' },
  btl: { label: 'Buy-to-let investors', angle: 'buy-to-let deals: gross and net yields, cash flow after mortgage, tenant demand' },
  sa: { label: 'Serviced accommodation / R2R / rent-to-rent', angle: 'R2R and SA deals: landlord-approved properties, nightly rates, occupancy, monthly profit' },
  brrr: { label: 'BRRR / refurb / flips', angle: 'below-market refurb deals: purchase price vs end value, refurb costs, money left in' },
  sourcing: { label: 'Deal sourcing / sourcers', angle: 'working with other sourcers and investors: packaged, vetted deals, compliant sourcing' },
  beginners: { label: 'New / beginner investors', angle: 'helping new investors get their first deal: hand-held, numbers explained, low entry points' },
  auction: { label: 'Auctions & below market value', angle: 'BMV and auction deals: guide prices, quick completions, discounts' },
  commercial: { label: 'Commercial & development', angle: 'commercial, mixed-use and development opportunities: conversions, permitted development, yields' },
  regional: { label: 'Local / regional property', angle: 'deals in this area and nearby, plus wider UK options' },
  marketplace: { label: 'Property buy / sell / marketplace', angle: 'investment-ready deals for buyers looking now' },
  general: { label: 'General property investing', angle: 'deals across every strategy and area' },
};

export function createFacebook(file) {
  let data = { groups: [] };
  try {
    data = { groups: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    // nothing saved yet
  }
  const save = () => fs.writeFileSync(file, JSON.stringify(data, null, 2));
  const str = (v, n) => String(v ?? '').trim().slice(0, n);

  return {
    groups: () => data.groups,
    get: (id) => data.groups.find((g) => g.id === id),

    save(input) {
      const url = str(input.url, 300);
      if (url && !/^https:\/\/(www\.|m\.|web\.)?facebook\.com\/groups\//i.test(url)) throw Object.assign(new Error('Use the group\'s link, e.g. https://www.facebook.com/groups/…'), { status: 400 });
      const name = str(input.name, 120);
      if (!name) throw Object.assign(new Error('Add the group name.'), { status: 400 });
      const existing = input.id ? data.groups.find((g) => g.id === input.id) : null;
      const g = {
        ...(existing || { id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, posts: [], createdAt: new Date().toISOString() }),
        name,
        url,
        type: GROUP_TYPES[input.type] ? input.type : 'general',
        area: str(input.area, 80),
        rules: str(input.rules, 600),
        everyDays: Math.max(1, Math.min(60, Number(input.everyDays) || 7)),
        members: str(input.members, 20),
      };
      if (existing) Object.assign(existing, g);
      else data.groups.push(g);
      save();
      return g;
    },

    remove(id) {
      data.groups = data.groups.filter((g) => g.id !== id);
      save();
    },

    markPosted(id, text) {
      const g = data.groups.find((x) => x.id === id);
      if (!g) return null;
      g.posts = [...(g.posts || []), { at: new Date().toISOString(), text: str(text, 3000) }].slice(-20);
      g.lastPostedAt = g.posts.at(-1).at;
      save();
      return g;
    },

    /** Days until this group is due another post (0 or less = due now). */
    dueIn(g) {
      if (!g.lastPostedAt) return 0;
      return Math.ceil(g.everyDays - (Date.now() - Date.parse(g.lastPostedAt)) / 86_400_000);
    },
  };
}

/** Facebook searches that find groups where people are looking for property deals. */
export const GROUP_SEARCHES = [
  'property investors UK',
  'property deals UK',
  'HMO investors UK',
  'buy to let investors UK',
  'serviced accommodation UK',
  'rent to rent UK',
  'BRRR property UK',
  'below market value property UK',
  'property auction UK',
  'property sourcing UK',
  'property networking UK',
  'property investment beginners UK',
];
