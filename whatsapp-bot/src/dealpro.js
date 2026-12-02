// Deal searches through Deal Pro (usedealpro.com) instead of Claude: the bot signs in to your Deal Pro
// account and runs the same Deal Finder search you'd run on the site (all its platforms, plus off-market
// mode for purchases), then turns the ranked results into the deal pack.
// Settings: "dealPro": { "email": "you@…", "level": "standard", "offMarket": true } in config.business.json,
// and your Deal Pro password in Terminal (never in the settings file): DEALPRO_PASSWORD.
import { wantsToRent } from './broker.js';

const BUY_SITES = ['Rightmove', 'Zoopla', 'OnTheMarket', 'Gumtree', 'Facebook', 'EIG', 'AuctionHouse', 'Allsop', 'SDL', 'SavillsAuctions', 'iamsold'];
const RENT_SITES = ['OpenRent', 'SpareRoom', 'Rightmove', 'Zoopla', 'Gumtree', 'Facebook'];
const COMMERCIAL_SITES = ['RightmoveCommercial', 'Realla', 'NovaLoca', 'LoopNet'];
// "Anywhere in England" etc.: Deal Pro needs places, so these are searched (change with dealPro.anywhereAreas).
const ANYWHERE = ['Manchester', 'Liverpool', 'Birmingham', 'Leeds', 'Sheffield', 'Nottingham'];

const money = (n) => `£${Math.round(n).toLocaleString('en-GB')}`;

/** What the client wants → Deal Pro's Deal Finder filters and sites. */
export function dealProQuery(details = {}, cfg = {}) {
  const rent = wantsToRent(details);
  const text = `${details.strategy || ''} ${details.lookingFor || ''} ${details.notes || ''}`;
  const commercial = /commercial|shop|office|retail|industrial|warehouse|mixed.use/i.test(text);
  const areasText = String(details.areas || '');
  const anywhere = /anywhere|nationwide|england|\buk\b|united kingdom|open to (any|all)|any ?where|flexible/i.test(areasText);
  const loc = anywhere ? (cfg.anywhereAreas || ANYWHERE).join(', ') : areasText;
  // Budget: the biggest figure is the maximum ("below 750k", "£200-300k", "£1,500 pcm").
  const b = String(details.budget || '').toLowerCase();
  const nums = [...b.matchAll(/(\d[\d,.]*)\s*(m|k)?/g)].map(([, n, unit]) => {
    let v = Number(n.replace(/,/g, ''));
    if (unit === 'm') v *= 1_000_000;
    else if (unit === 'k') v *= 1000;
    else if (!rent && v < 5000) v *= 1000;
    return v;
  }).filter((v) => v > 0);
  const max = nums.length ? Math.max(...nums) : undefined;
  const min = nums.length > 1 && !/below|under|up to|max/i.test(b) ? Math.min(...nums) : undefined;
  const beds = String(details.lookingFor || details.notes || '').match(/(\d)\s*\+?\s*(?:-|to)?\s*\d?\s*bed/i);
  const filters = {
    mode: rent ? 'rent' : 'buy',
    loc,
    ...(max ? { max } : {}),
    ...(min ? { min } : {}),
    ...(beds ? { beds: String(Math.min(4, Number(beds[1]))) } : {}),
    strategy: String(details.strategy || 'auto').slice(0, 120),
    notes: [details.lookingFor, details.strategy, details.finance && `Finance: ${details.finance}`, details.notes].filter(Boolean).join('. ').slice(0, 800),
    ...(cfg.offMarket !== false ? { offmarket: true } : {}),
  };
  const sites = commercial ? COMMERCIAL_SITES : rent ? RENT_SITES : BUY_SITES;
  return { filters, sites, rent };
}

export function createDealPro({ getConfig }) {
  const cfg = () => getConfig().dealPro ?? {};
  const base = () => String(cfg().url || 'https://usedealpro.com').replace(/\/+$/, '');
  const password = () => process.env.DEALPRO_PASSWORD || '';
  let token = null;
  let tokenUntil = 0;

  const ready = () => Boolean(cfg().email && password());

  async function login() {
    if (token && Date.now() < tokenUntil) return token;
    if (!ready()) throw new Error(!cfg().email ? 'No Deal Pro email set (dealPro.email in the settings)' : 'No Deal Pro password set (DEALPRO_PASSWORD in Terminal)');
    const res = await fetch(`${base()}/.netlify/identity/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'password', username: cfg().email, password: password() }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(`Deal Pro sign-in failed: ${data.error_description || data.msg || res.status}`);
    token = data.access_token;
    tokenUntil = Date.now() + Math.max(60, (data.expires_in || 3600) - 300) * 1000;
    return token;
  }

  async function call(method, pathname, body) {
    const t = await login();
    const res = await fetch(`${base()}${pathname}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: `nf_jwt=${encodeURIComponent(t)}`, Authorization: `Bearer ${t}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) token = null;
    if (!res.ok) throw new Error(`Deal Pro: ${data.error || res.status}`);
    return data;
  }

  /**
   * Run a Deal Finder search. Resolves like the Claude search: { summary, deals: [...] }.
   * onStep({kind,text}) gets progress; onStart({ kill }) lets the dashboard stop it.
   */
  async function searchDeals(config, details, { exclude = [], onStep = () => {}, onStart = () => {} } = {}) {
    const { filters, sites, rent } = dealProQuery(details, cfg());
    const level = filters.offmarket && !rent ? 'deep' : cfg().level || 'standard';
    onStep({ kind: 'search', text: `Deal Pro Deal Finder: ${sites.length} platforms${filters.offmarket ? ' + off-market' : ''} in ${filters.loc}${filters.max ? ` up to ${money(filters.max)}` : ''}` });
    const { jobId } = await call('POST', '/api/analyze-deal', { kind: 'search', level, sites, filters });
    let stopped = false;
    onStart({ pid: null, kill: () => { stopped = true; call('DELETE', `/api/analyze-deal?job=${jobId}`).catch(() => {}); } , stoppedByUser: false });
    const until = Date.now() + (config.broker?.searchTimeoutMinutes ?? 35) * 60_000;
    let last = '';
    let job;
    for (;;) {
      if (stopped) throw new Error('Stopped by you from the dashboard.');
      if (Date.now() > until) {
        call('DELETE', `/api/analyze-deal?job=${jobId}`).catch(() => {});
        throw new Error('The Deal Pro search took too long and was stopped.');
      }
      await new Promise((r) => setTimeout(r, 15_000));
      job = await call('GET', `/api/analyze-deal?job=${jobId}`).catch((err) => ({ status: 'polling', error: err.message }));
      const p = job.progress;
      const line = p ? `Deal Pro: ${p.phase} · ${p.found} found${p.verified ? ` · ${p.verified} checked` : ''}${p.removed ? ` · ${p.removed} dead links removed` : ''}` : '';
      if (line && line !== last) onStep({ kind: 'fetch', text: (last = line) });
      if (job.status === 'done' || job.status === 'error') break;
    }
    call('DELETE', `/api/analyze-deal?job=${jobId}`).catch(() => {});
    if (job.status === 'error') throw new Error(`The Deal Pro search failed: ${job.error || 'unknown error'}`);
    onStep({ kind: 'ok', text: 'Deal Pro search finished' });
    return toDeals(job.analysis || {}, { details, exclude, count: config.broker?.dealsPerPack ?? 4, base: base(), rent });
  }

  return {
    ready,
    searchDeals,
    status: () => ({ email: cfg().email || '', hasPassword: !!password(), url: base() }),
    /** Check the sign-in works (for diagnostics). */
    async verify() {
      await login();
      await call('GET', '/api/analyze-deal');
      return true;
    },
  };
}

/** Deal Pro's ranked results → the deals the pack is made from. */
export function toDeals(analysis, { details = {}, exclude = [], count = 4, base = 'https://usedealpro.com', rent = false } = {}) {
  const listings = (analysis.listings || []).filter((l) => l.confirmed !== false);
  const confirmed = listings.filter((l) => l.confirmed);
  const pool = confirmed.length ? confirmed : listings;
  const picks = analysis.ranking?.picks || analysis.ranking?.scores || [];
  const skip = new Set(exclude);
  const ordered = [
    ...picks.map((p) => ({ l: pool[Number(p.id)], p })).filter((x) => x.l),
    ...pool.map((l) => ({ l, p: null })),
  ].filter((x, i, a) => a.findIndex((y) => y.l === x.l) === i && !skip.has(x.l.url));
  const abs = (u) => (/^https?:\/\//i.test(u) ? u : `${base}${u.startsWith('/') ? '' : '/'}${u}`);
  const deals = ordered.slice(0, count).map(({ l, p }) => {
    const price = l.mode === 'rent' || rent ? `${money(l.price)} pcm` : money(l.price);
    const signals = [...new Set([...(l.signals || []), ...(l.textSignals || [])])];
    return {
      title: `${l.beds != null ? `${l.beds}-bed ` : ''}${String(l.type || 'property').toLowerCase()}`.replace(/^./, (c) => c.toUpperCase()),
      area: [l.area, l.postcode ? String(l.postcode).split(' ')[0] : ''].filter(Boolean).join(' ').slice(0, 60),
      address: [l.title, l.postcode].filter(Boolean).join(', '),
      price,
      strategy: String(details.strategy || (rent ? 'R2R' : 'BTL')).slice(0, 40),
      verdict: p?.verdict || 'Potential',
      score: Number.isFinite(p?.score) ? p.score : 60,
      headline: p?.key_figure || price,
      verdictText: p?.reason ? `${p.reason}` : '',
      propertyFacts: [l.type, l.beds != null ? `${l.beds} bedrooms` : '', l.furnished && l.furnished !== 'Not stated' ? l.furnished : '', l.details?.availableFrom ? `Available ${l.details.availableFrom}` : '', l.daysOnMarket != null ? `${l.daysOnMarket} days on the market` : '', ...(l.details?.highlights || [])].filter(Boolean).join(' · '),
      floorArea: '',
      keyFigures: [{ label: rent ? 'Rent' : 'Asking price', value: price }, ...(p?.key_figure ? [{ label: 'Estimate', value: p.key_figure }] : [])],
      comparables: [],
      refurb: [],
      numbers: [],
      whyItFits: p?.reason || '',
      watchOut: signals.length ? `Seller signals in the advert: ${signals.join(', ')}. These aren't proof the seller will negotiate.` : '',
      listingUrl: l.url,
      source: l.site || 'Deal Pro',
      photos: (l.photos || []).map(abs).slice(0, 5),
    };
  });
  const r = analysis.ranking || {};
  return { summary: r.explanation || r.summary || `Deal Pro found ${listings.length} matching listings.`, deals };
}
