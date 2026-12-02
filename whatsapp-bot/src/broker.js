// The deal broker: turns an investor's criteria into a deal pack.
// The search is done by Claude Code on this Mac, which uses your Claude subscription
// (you sign in once with `claude`), with web search to find live UK listings.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PAIR = { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'], additionalProperties: false };
const DEAL_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Two or three sentences for the investor: what you found and how it matches their criteria.' },
    deals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'e.g. "3-bed semi-detached house needing modernisation". Never a street name, house number or building name.' },
          area: { type: 'string', description: 'Town and postcode district only, e.g. "Chingford E4". Never a street or full postcode.' },
          address: { type: 'string', description: 'The full address as listed (only shown to the deal sourcer, never to the investor).' },
          price: { type: 'string', description: 'Asking price, guide price or monthly rent as advertised, e.g. "£300,000+ (auction guide)" or "£850 pcm"' },
          strategy: { type: 'string', description: 'The strategy this suits, e.g. "HMO", "BTL", "BRRR", "Flip", "R2SA"' },
          verdict: { type: 'string', enum: ['Strong', 'Potential', 'Weak'] },
          score: { type: 'integer', description: '0-100: how good a deal this is for this investor' },
          headline: { type: 'string', description: 'The one-line answer, e.g. "Maximum offer £435,000" or "Est. cash flow £1,150 a month"' },
          verdictText: { type: 'string', description: '1-3 sentences: when the deal works and when it does not (e.g. at what price).' },
          propertyFacts: { type: 'string', description: 'What the property is: type, bedrooms and rooms, condition, garden/parking, tenure, vacant or tenanted, council tax band, EPC, how it is being sold (auction date, guide). No street address or house number.' },
          floorArea: { type: 'string', description: 'Floor area with source (EPC register) or an estimate from similar houses, e.g. "77 m² (829 sq ft), from the EPC". Empty if unknown.' },
          keyFigures: { type: 'array', items: PAIR, description: 'Up to 6 headline figures (purchase price, end value, refurb, profit, ROI, yield, cash flow...). Mark estimates "(est.)".' },
          comparables: {
            type: 'array',
            description: '2-4 sold comparables from the last 2 years (Land Registry prices), nearest and most similar first.',
            items: {
              type: 'object',
              properties: {
                address: { type: 'string', description: 'Full address (only shown to the deal sourcer).' },
                description: { type: 'string', description: 'e.g. "3-bed semi-detached, same road" or "3-bed terrace, 0.4 miles away"' },
                floorArea: { type: 'string' },
                price: { type: 'string' },
                date: { type: 'string' },
                condition: { type: 'string', description: 'Condition from the sales listing, or "not described in a public listing"' },
                evidenceUrl: { type: 'string', description: 'Where the sale can be checked (only shown to the deal sourcer).' },
              },
              required: ['address', 'description', 'floorArea', 'price', 'date', 'condition', 'evidenceUrl'],
              additionalProperties: false,
            },
          },
          refurb: { type: 'array', items: PAIR, description: 'Itemised refurbishment costs including a contingency and a total row, if work is needed. Empty if none.' },
          numbers: { type: 'array', items: PAIR, description: 'The numbers after all costs, row by row: purchase price, fees, stamp duty (additional-property rates), legal and survey, refurbishment, holding costs, total cash in, end value or rent, selling costs, profit, ROI / yield / cash flow. Estimates marked "(est.)".' },
          whyItFits: { type: 'string', description: 'One or two sentences on why it suits this investor.' },
          watchOut: { type: 'string', description: 'The main risk or thing to check. Empty if none.' },
          listingUrl: { type: 'string', description: 'The live listing page you checked (only shown to the deal sourcer).' },
          photos: {
            type: 'array',
            items: { type: 'string' },
            description: 'Up to 4 direct image URLs (jpg/png/webp) of this property, taken from the listing page (its photo gallery or og:image). Empty if you could not find any.',
          },
          source: { type: 'string', description: 'The website or auction house it is listed with (only shown to the deal sourcer).' },
        },
        required: ['title', 'area', 'address', 'price', 'strategy', 'verdict', 'score', 'headline', 'verdictText', 'propertyFacts', 'floorArea', 'keyFigures', 'comparables', 'refurb', 'numbers', 'whyItFits', 'watchOut', 'listingUrl', 'photos', 'source'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'deals'],
  additionalProperties: false,
};

const LABELS = { lookingFor: 'Looking for', strategy: 'Strategy', areas: 'Areas', budget: 'Budget', timeline: 'Timeline', finance: 'Finance', notes: 'Notes' };

export const criteriaText = (details) =>
  Object.entries(details)
    .filter(([, v]) => v)
    .map(([k, v]) => `${LABELS[k] || k}: ${v}`)
    .join('\n');

/** Stable fingerprint of what the investor wants, so a new search runs only when it changes. */
/**
 * Fingerprint of what the client wants, so a new (expensive) search runs only when it really
 * changes. The AI re-reads criteria from every message and words them differently ("BTL" vs
 * "buy to let", "£300k" vs "up to 300k"), so this compares meaning, not wording.
 */
export function criteriaKey(details) {
  const t = (k) => String(details[k] || '').toLowerCase();
  const STRATS = [
    ['r2hmo', /r2hmo|rent.?to.?rent.{0,10}hmo/], ['r2sa', /r2sa|rent.?to.?(rent.?)?sa\b|rent.?to.?serviced/], ['r2r', /r2r|rent.?to.?rent/],
    ['sa', /\bsa\b|serviced/], ['hmo', /hmo|multi.?let/], ['brrr', /brr/], ['flip', /flip/], ['btl', /btl|buy.?to.?let/],
    ['commercial', /commercial|shop|retail|office/], ['auction', /auction/], ['bmv', /bmv|below market/], ['rental', /rental|to rent|rooms? for|lodg/], ['development', /develop|planning gain|land/],
  ];
  let found = STRATS.filter(([, re]) => re.test(`${t('strategy')} ${t('lookingFor')}`)).map(([k]) => k);
  if (found.includes('r2hmo')) found = found.filter((k) => !['hmo', 'r2r'].includes(k));
  if (found.includes('r2sa')) found = found.filter((k) => !['sa', 'r2r'].includes(k));
  if (found.some((k) => k.startsWith('r2'))) found = found.filter((k) => k !== 'rental'); // rent-to-rent isn't a rental search
  const strategy = found.sort().join(',') || t('strategy').replace(/[^a-z]/g, '');
  const areas = [...new Set(t('areas').replace(/\b(ideally|around|and|or|area|areas|the|near|in|uk|anywhere)\b/g, ' ').match(/[a-z]{2,}\d*|[a-z]{1,2}\d{1,2}/g) || [])].sort().join(',');
  const nums = (t('budget').match(/\d[\d,.]*\s*[km]?/g) || []).map((x) => {
    let n = parseFloat(x.replace(/,/g, ''));
    if (/m/.test(x)) n *= 1_000_000;
    else if (/k/.test(x)) n *= 1000;
    else if (n < 5000 && !/pcm|month|\bpm\b|p\/m|per room/.test(t('budget'))) n *= 1000; // "300" in a purchase budget means £300k
    return /pcm|month|\bpm\b|p\/m|per room/.test(t('budget')) ? `m${Math.round(n / 100)}` : Math.round(n / 25_000);
  });
  const budget = [...new Set(nums)].sort().join('-') || (/open|flexible|no (specific )?budget/.test(t('budget')) ? 'open' : '');
  const finance = /cash/.test(t('finance')) ? 'cash' : /mortgage|finance|bridg/.test(t('finance')) ? 'mortgage' : '';
  return [strategy, areas, budget, finance].join('|');
}

export function isReady(details, config) {
  const need = config.broker?.requiredFields ?? ['strategy', 'areas', 'budget'];
  return need.every((f) => String(details[f] || '').trim());
}

/** True when the client wants somewhere to rent (rooms, flats, houses), not a deal to buy. */
/** They want to RENT property (for themselves, rooms, or rent-to-rent / company lets / SA / social housing leases), not buy it. */
export const wantsToRent = (details = {}) => {
  const t = `${details.strategy || ''} ${details.lookingFor || ''} ${details.notes || ''}`;
  // Routes that end in owning it are purchases, even if they're run as SA or HMO meanwhile.
  if (/lease.?option|option to (buy|purchase)|purchase option|rent.?to.?(buy|own)|delayed completion|seller financ|vendor financ|\bexchange with\b/i.test(t)) return false;
  const rentToRent = /rent.?to.?rent|\br2r\b|r2hmo|r2sa|company let|serviced accom|to lease|lease (a|the) |social housing|supported (accommodation|living|housing)/i.test(t);
  // Buying signals win (a "supermarket-let investment" or "buy-to-let" is a purchase, not a rental).
  if (!rentToRent && /\bbuy|purchas|invest|freehold|\bbtl\b|yield|commercial|auction|\bbmv\b|brrr|flip|develop|let to |-let\b|tenanted/i.test(t)) return false;
  return rentToRent || isRental(details);
};
export const isRental = (details) => /\b(rental|to rent|for rent|rent(ing)? (a|rooms?)|rooms?|lodg|pcm|per month|monthly rent|let(ting)?s?)\b/i.test(`${details.strategy || ''} ${details.lookingFor || ''}`) && !/rent.?to.?rent|r2r|r2sa|serviced/i.test(`${details.strategy || ''} ${details.lookingFor || ''}`);

// Every platform Deal Pro's Deal Finder searches, plus its off-market signals (kept in step with Deal Pro).
const PLATFORMS = {
  rent: ['OpenRent (openrent.co.uk, mostly private landlords)', 'SpareRoom (spareroom.co.uk, rooms and whole homes)', 'Rightmove to-rent', 'Zoopla to-rent', 'OnTheMarket', 'Gumtree property', 'Facebook Marketplace property (facebook.com/marketplace/item/…)', 'local letting agents\' own sites'],
  buy: ['Rightmove', 'Zoopla', 'OnTheMarket', 'PrimeLocation', 'Purplebricks', 'Gumtree property', 'Facebook Marketplace property (facebook.com/marketplace/item/…)', 'EIG Property Auctions (lots from many auctioneers, incl. unsold lots)', 'Auction House UK', 'Allsop', 'SDL Auctions', 'Savills Auctions', 'iamsold', 'Pugh / BTG Eddisons auctions'],
  commercial: ['Rightmove Commercial', 'LoopNet', 'Zoopla commercial', 'EIG and Allsop / Savills / Acuitus commercial lots', 'commercial agents\' own sites'],
};
const OFF_MARKET = {
  buy: 'probate or deceased-estate sales, repossessions / mortgagee / receiver sales, auction lots and lots unsold in the last 30 days ("post-auction", "available now"), "cash buyers only" or unmortgageable, needs modernisation, reduced several times or on the market for months, chain-free quick sales, tenanted investments, and sales direct from owners (Facebook Marketplace, Gumtree)',
  rent: 'landlords letting direct with no agent (OpenRent, Gumtree, Facebook Marketplace), landlords who say they are open to a company let, sublet, rent-to-rent or serviced accommodation, homes available for weeks or reduced, and tired or unfurnished homes a landlord wants let quickly',
};
function platformGuide(details, mode) {
  const commercial = /commercial|retail|shop|office|industrial|mixed[- ]use|supermarket|warehouse/i.test(`${details.strategy} ${details.lookingFor} ${details.notes}`);
  return `- Search EVERY relevant platform Deal Pro uses (use "site:" searches, e.g. site:openrent.co.uk …): ${[...PLATFORMS[mode], ...(commercial ? PLATFORMS.commercial : [])].join('; ')}.
- ALSO run an off-market pass and prefer what it finds: ${OFF_MARKET[mode]}. Tag each deal's verdictText with why it stands out (e.g. "Probate", "Landlord direct", "Unsold at auction", "Open to company let").
- Facebook: Marketplace adverts can be found through web search (site:facebook.com/marketplace …). Facebook groups need a login, so don't try them; say "check the Facebook groups" in the summary if the search was thin.`;
}

function rentalPrompt(details, { exclude = [], count = 4 }) {
  return `You are finding UK rental properties for a client (they may be renting for themselves or placing their own clients). Find ${count} real, currently available rentals that match.

WHAT THEY NEED:
${criteriaText(details)}

How to search:
${platformGuide(details, 'rent')}
- Use web search to find live rental listings: SpareRoom (rooms), OpenRent, Rightmove and Zoopla to-rent, OnTheMarket, Gumtree, Facebook Marketplace and letting agents. Rooms in shared houses if they want rooms; whole flats/houses if they want a whole property.
- Open each listing page to confirm it's still available and the rent, bills, deposit and available date are right. Leave out anything let agreed or that you couldn't open.
- Stay within their monthly budget and area. If little matches, widen to neighbouring areas with good transport links and say so in the summary.
- From each listing page, collect up to 4 direct photo URLs of the property (the gallery images or the og:image).
- For each one fill in: title (e.g. "Double room in 4-bed house share" — never the street), area (town + postcode district), price = rent as advertised (e.g. "£950 pcm, bills included"), strategy = "Rental", verdict and score for how well it fits them, headline (e.g. "£950 pcm · available 1 Dec · bills included"), verdictText, propertyFacts (bedrooms, furnished, bills, deposit, minimum term, available from, who it suits, transport), keyFigures (rent, deposit, bills, available from, minimum term), whyItFits, watchOut, listingUrl, address, source, photos. comparables, refurb and numbers can be empty lists, or numbers can show the move-in costs (first month + deposit + fees).
${exclude.length ? `- They have already been sent these, so do not include them again:\n${exclude.map((u) => `  - ${u}`).join('\n')}\n` : ''}- Never invent a listing. If you genuinely can't find suitable live rentals, return an empty "deals" list and explain why in the summary.`;
}

export function searchPrompt(details, { exclude = [], count = 4, fee = '' }) {
  if (isRental(details)) return rentalPrompt(details, { exclude, count });
  return `You are sourcing UK property investment deals for an investor. Find ${count} real, currently available properties that match their criteria.

THE INVESTOR'S CRITERIA:
${criteriaText(details)}

How to search:
${platformGuide(details, /r2r|r2hmo|r2sa|rent[- ]?to[- ]?rent|serviced|\bsa\b|company let|social|supported/i.test(details.strategy || '') ? 'rent' : 'buy')}
- Use web search to find live listings on UK property sites: Rightmove, Zoopla, OnTheMarket, auction sites (EIG, Auction House, Allsop, SDL, iamsold) for purchases, and OpenRent, SpareRoom, Rightmove and Zoopla lettings for rent-to-rent or serviced accommodation.
- Open each listing page to confirm it is still available and the details are right. Leave out anything sold, let, under offer or that you could not open.
- From each listing page, collect up to 4 direct photo URLs of the property (the gallery images or the og:image), so the deal pack can show them.
- Stay within their budget and areas. If very little matches, widen to neighbouring areas and say so in the summary.
- If they're open on location ("anywhere", "UK-wide", "not fussed"), start with London and the commuter belt, which is our strongest area, then add other strong-yield areas that fit their budget.
- For each deal, build the evidence like a professional deal pack:
  - The property facts from the listing and the EPC register (floor area from the EPC; if there's no EPC, estimate it from similar houses nearby and say so).
  - 2-4 sold comparables from the last 2 years (Land Registry sold prices, e.g. via Rightmove or Zoopla house prices, Housemetric for floor areas), nearest and most similar first, with condition where a listing describes it.
  - For auctions, what similar lots at that auction house sold for against their guides, and a realistic price.
  - An itemised refurbishment breakdown with a contingency, if work is needed.
  - The numbers after all costs, row by row (stamp duty at additional-property rates, legal and survey, fees, refurbishment, holding costs${'${FEE}'}, total cash in, end value or rent, selling costs, profit, ROI / yield / cash flow), and the highest price at which it still works.
- Use realistic local rents and costs and mark every estimate "(est.)". Never invent facts about a property; say "not found" where you couldn't confirm something.
${exclude.length ? `- They have already been sent these, so do not include them again:\n${exclude.map((u) => `  - ${u}`).join('\n')}\n` : ''}- Be efficient (this runs on the owner's Claude subscription): aim for about 16 web searches and 16 page opens (cover the platforms in as few searches as you can) in total, stop once you have enough good deals, and don't re-check pages you've already read.
- If you genuinely cannot find any suitable live deals, return an empty "deals" list and explain why in the summary.`.replace('${FEE}', fee ? `, the sourcing fee (${fee})` : '');
}

/**
 * Run the search with Claude Code (your Claude subscription). Resolves to { summary, deals }.
 * Throws an Error with a plain-English message if Claude Code isn't installed or signed in.
 */
/** A plain-English line for one step Claude takes, for the dashboard's live view. */
function describeStep(e) {
  if (e.type === 'system' && e.subtype === 'init') return { kind: 'start', text: `Claude started${e.model ? ` (${e.model})` : ''}` };
  if (e.type === 'assistant') {
    const out = [];
    for (const c of e.message?.content || []) {
      if (c.type === 'tool_use' && c.name === 'WebSearch') out.push({ kind: 'search', text: `Searched the web: "${c.input?.query || ''}"`, id: c.id });
      else if (c.type === 'tool_use' && c.name === 'WebFetch') {
        let where = c.input?.url || '';
        try {
          const u = new URL(where);
          where = `${u.hostname.replace(/^www\./, '')}${u.pathname.length > 1 ? u.pathname.slice(0, 60) : ''}`;
        } catch {
          // keep as is
        }
        out.push({ kind: 'open', text: `Opened ${where}`, id: c.id });
      } else if (c.type === 'tool_use' && c.name === 'StructuredOutput') out.push({ kind: 'write', text: `Writing up ${c.input?.deals?.length ?? ''} deal${c.input?.deals?.length === 1 ? '' : 's'} for the pack` });
      else if (c.type === 'tool_use') out.push({ kind: 'tool', text: `Used ${c.name}`, id: c.id });
      else if (c.type === 'text' && c.text?.trim()) out.push({ kind: 'note', text: c.text.trim().slice(0, 400) });
    }
    return out;
  }
  if (e.type === 'user') {
    const out = [];
    for (const c of Array.isArray(e.message?.content) ? e.message.content : []) {
      if (c.type !== 'tool_result') continue;
      const body = typeof c.content === 'string' ? c.content : JSON.stringify(c.content || '');
      const failed = c.is_error || /refused|blocked|error|403|404|failed/i.test(body.slice(0, 200));
      out.push({ kind: failed ? 'fail' : 'ok', text: failed ? `Couldn't open it: ${body.slice(0, 120)}` : 'Got it', for: c.tool_use_id });
    }
    return out;
  }
  return null;
}

/**
 * Run the search with Claude Code (your Claude subscription). Resolves to { summary, deals }.
 * onStep(step) is called live for each thing Claude does (searches, pages opened…), and
 * onStart(child) with the running process, so it can be watched and stopped.
 * Throws an Error with a plain-English message if Claude Code isn't installed or signed in.
 */
export function searchDeals(config, details, { exclude = [], onStep = () => {}, onStart = () => {} } = {}) {
  const b = config.broker ?? {};
  const args = [
    '-p', searchPrompt(details, { exclude, count: b.dealsPerPack ?? 4, fee: b.sourcingFee || '' }),
    '--output-format', 'stream-json',
    '--verbose',
    '--json-schema', JSON.stringify(DEAL_SCHEMA),
    '--tools', 'WebSearch,WebFetch',
    '--allowedTools', 'WebSearch', 'WebFetch',
    '--no-session-persistence',
    ...(b.model ? ['--model', b.model] : []),
  ];
  // Run in an empty folder so Claude Code doesn't pick up any project's files or settings.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'deal-search-'));
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(b.claudePath || 'claude', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return reject(err);
    }
    onStart(child);
    let final = null;
    let stderr = '';
    let buf = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, (b.searchTimeoutMinutes ?? 35) * 60_000);
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (e.type === 'result') final = e;
        const steps = describeStep(e);
        for (const st of [].concat(steps || [])) onStep({ at: new Date().toISOString(), ...st });
      }
    });
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-2000)));
    child.on('error', (err) => {
      clearTimeout(timer);
      fs.rmSync(cwd, { recursive: true, force: true });
      if (err.code === 'ENOENT') return reject(new Error('Claude Code is not installed on this Mac. Install it with: npm install -g --prefix ~/.local @anthropic-ai/claude-code — then run `claude` once and sign in with your Claude account.'));
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      fs.rmSync(cwd, { recursive: true, force: true });
      if (child.stoppedByUser) return reject(new Error('Stopped by you from the dashboard.'));
      if (timedOut) return reject(new Error('The deal search took too long and was stopped.'));
      if (!final) {
        const why = stderr.trim().slice(0, 300);
        if (/log ?in|auth|credential|sign in/i.test(why)) return reject(new Error('Claude Code is not signed in. Open Terminal, run `claude`, and sign in with your Claude account.'));
        return reject(new Error(`The deal search failed: ${why || (signal ? `stopped (${signal})` : `exit code ${code}`)}`));
      }
      if (final.is_error || !final.structured_output) {
        const msg = String(final.result || final.subtype || 'unknown error');
        if (/log ?in|auth|credential/i.test(msg)) return reject(new Error('Claude Code is not signed in. Open Terminal, run `claude`, and sign in with your Claude account.'));
        if (/limit|usage/i.test(msg)) return reject(new Error(`Your Claude subscription limit was reached: ${msg.slice(0, 200)}`));
        return reject(new Error(`The deal search failed: ${msg.slice(0, 300)}`));
      }
      const res = final.structured_output;
      res.deals = (res.deals || []).filter((d) => d.title && d.price);
      resolve(res);
    });
  });
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Download each deal's photos and keep them inside the pack itself (as data), so the pack has
 * no links back to the listing and works anywhere. Skips anything that isn't a reasonable image.
 */
export async function embedPhotos(deals, { perDeal = 3, maxBytes = 1_500_000, totalBytes = 12_000_000 } = {}) {
  let total = 0;
  const out = [];
  for (const d of deals) {
    const photoData = [];
    for (const url of (d.photos || []).filter((u) => /^https:\/\//i.test(u)).slice(0, perDeal + 2)) {
      if (photoData.length >= perDeal || total > totalBytes) break;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36', Accept: 'image/*' } });
        const type = (res.headers.get('content-type') || '').split(';')[0].trim();
        if (!res.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 3_000 || buf.length > maxBytes) continue; // icons/blank images, or too big
        total += buf.length;
        photoData.push(`data:${type};base64,${buf.toString('base64')}`);
      } catch {
        // photo not available: carry on without it
      }
    }
    out.push({ ...d, photoData });
  }
  return out;
}

/**
 * The deal pack as one self-contained HTML document, in the Deal Pro evidence-pack style:
 * a dark page of deal cards, each opening into a white pack with the verdict, property facts,
 * comparables, refurbishment and the numbers. Also used for the PDF (expanded).
 * Client copy (includeLinks false) is pre-NDA: no street address, house number, listing or
 * evidence links, agent, auction house or website names; comparables by description only.
 * Always ends "Found by Deal Pro".
 */
/** What has to be confirmed before a client can use a property for their strategy (shown in every pack). */
export function strategyCheck(strategy = '') {
  const s = String(strategy).toLowerCase();
  if (/r2r|r2hmo|r2sa|rent[- ]?to[- ]?rent|company let|serviced|\bsa\b|social|supported|exempt|sublet/.test(s))
    return 'Not yet confirmed for rent-to-rent. Each property still has to be confirmed with the agent/landlord for your strategy (consent to a company let and subletting, and for HMO/SA use where relevant) before you commit or pay anything. We confirm this for the ones you want to go ahead with.';
  if (/hmo/.test(s)) return 'Not yet confirmed for HMO use. Licensing, Article 4/planning and room sizes still have to be confirmed for each property before you commit.';
  if (/flip|brrr|refurb|develop|convert|planning/.test(s)) return 'Not yet confirmed for your plans. Planning, building condition and the numbers still have to be confirmed for each property before you commit.';
  return 'Each property still has to be confirmed for your strategy (and checked with your own due diligence) before you commit.';
}

export function packHtml({ clientName, ownerName, details, summary, deals, includeLinks = false, expanded = false }) {
  const owner = includeLinks;
  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const table = (head, rows) =>
    rows.length ? `<div class="tw"><table${head.length <= 2 ? ' class="two"' : ''}><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
  const bold = (t) => (/^(total|profit|roi|net|cash flow|gross yield|money left)/i.test(t) ? `<b>${esc(t)}</b>` : esc(t));
  const link = (u, t) => (owner && /^https:\/\//.test(u || '') ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>` : '');

  const packs = deals
    .map((d, i) => {
      const photos = d.photoData || [];
      const comps = (d.comparables || []).map((c) => [
        esc(owner && c.address ? `${c.address} — ${c.description}` : c.description),
        esc(c.floorArea || '—'),
        `<b>${esc(c.price)}</b>`,
        esc(c.date),
        esc(c.condition || ''),
        ...(owner ? [link(c.evidenceUrl, 'Evidence') || '—'] : []),
      ]);
      const card = `<article class="card" id="deal${i + 1}">
  ${photos.length ? `<div class="photos${photos.length > 1 ? ' multi' : ''}">${photos.map((src, j) => `<img src="${src}" alt="Deal ${i + 1} photo ${j + 1}"${j === 0 ? ' class="main"' : ''}>`).join('')}</div>` : ''}
  <div class="cb">
    <h2>${esc(d.title)}<span class="pill v-${esc(d.verdict || 'Potential')}">${esc(d.verdict || 'Potential')}${Number.isFinite(d.score) ? ` · ${d.score}` : ''}</span></h2>
    <ul>
      <li><span class="e">📍</span><span>${esc(owner && d.address ? d.address : d.area)}</span></li>
      <li><span class="e">💷</span><span>${esc(d.price)}</span></li>
      <li><span class="e">🏷️</span><span>${esc(d.strategy)}</span></li>
      ${d.headline ? `<li><span class="e">🎯</span><span><b>${esc(d.headline)}</b></span></li>` : ''}
      ${(d.keyFigures || []).filter((f) => !(d.headline || '').includes(f.value)).slice(0, 3).map((f) => `<li><span class="e">📊</span><span>${esc(f.label)}: <b>${esc(f.value)}</b></span></li>`).join('')}
    </ul>
    <div class="acts"><details${expanded ? ' open' : ''}><summary class="btn"><span class="t1">View deal pack</span><span class="t2">Hide deal pack</span></summary>
      <div class="paper">
        <div class="top"><b>${owner ? 'Deal evidence' : 'Pre-NDA deal pack'}</b><span>${date}</span></div>
        <h1>${esc(d.title)}</h1>
        <div class="sub">${esc(owner && d.address ? d.address : d.area)} · ${esc(d.strategy)}${owner && d.source ? ` · ${esc(d.source)}` : ''}${owner && d.listingUrl ? ` · ${link(d.listingUrl, 'Listing')}` : ''}</div>
        <div class="verdict"><div><h2>${esc(d.headline || d.verdict)}</h2><p>${esc(d.verdictText || d.whyItFits)}</p></div><div class="score">${Number.isFinite(d.score) ? d.score : '—'}<span> /100</span></div></div>
        <h3>The property</h3>
        <p class="facts">${esc(d.propertyFacts || '')}</p>
        ${d.floorArea ? `<p class="facts"><b>Floor area:</b> ${esc(d.floorArea)}</p>` : ''}
        ${(d.keyFigures || []).length ? `<h3>Key numbers</h3><div class="grid">${d.keyFigures.map((f) => `<div><span>${esc(f.label)}</span><b>${esc(f.value)}</b></div>`).join('')}</div>` : ''}
        ${comps.length ? `<h3>Sold comparables (last 2 years)</h3>${table(['Comparable', 'Floor area', 'Sold', 'Date', 'Condition', ...(owner ? ['Evidence'] : [])], comps)}` : ''}
        ${(d.refurb || []).length ? `<h3>Refurbishment breakdown</h3>${table(['Item', 'Cost'], d.refurb.map((r) => [bold(r.label), /total/i.test(r.label) ? `<b>${esc(r.value)}</b>` : esc(r.value)]))}` : ''}
        ${(d.numbers || []).length ? `<h3>Numbers after all costs</h3>${table(['', 'Figure'], d.numbers.map((r) => [bold(r.label), /^(total|profit|roi)/i.test(r.label) ? `<b>${esc(r.value)}</b>` : esc(r.value)]))}` : ''}
        <h3>Why it fits you</h3><p class="facts">${esc(d.whyItFits)}</p>
        ${d.watchOut ? `<h3>What to check</h3><p class="facts">${esc(d.watchOut)}</p>` : ''}
        <p class="small"><b>To confirm:</b> ${esc(strategyCheck(details?.strategy))}</p>
        ${owner ? '' : '<p class="small">Pre-NDA summary: the address, listing and full evidence are shared once you\'d like to proceed with this deal.</p>'}
        <div class="pfoot"><span>${owner ? 'DEAL EVIDENCE' : 'PRE-NDA DEAL PACK'}</span><span>Made with Deal Pro</span></div>
      </div></details></div>
  </div>
</article>`;
      return card;
    })
    .join('');

  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Deals for ${esc(clientName)} · Deal Pro</title>
<style>
:root{--ground:#0B0B0D;--ink:#14161A;--ink2:#3F444D;--muted:#6B707A;--line:#E3E5E9;--soft:#F5F6F8;--card:#FFFFFF;--brand:#E0142B;--onground:#FFFFFF;--onground2:rgba(255,255,255,.72);color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased;padding:24px max(16px,env(safe-area-inset-right,0px)) 48px max(16px,env(safe-area-inset-left,0px))}
.wrap{max-width:820px;margin:0 auto}
.brandline{color:var(--brand);font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:12px}
.head{margin-bottom:16px}.head h1{margin:6px 0 8px;font-size:24px;line-height:1.2;color:var(--onground);text-wrap:balance}.head p{margin:0 0 10px;font-size:13.5px;color:var(--onground2)}.head p b{color:var(--onground)}
.head ul{margin:8px 0 0;padding-left:20px;color:var(--onground2);font-size:13.5px}.head li{margin:4px 0}.head li b{color:var(--onground)}
.card{background:var(--card);border-radius:10px;margin:0 0 16px;overflow:hidden}
.photos{display:grid;gap:3px;background:var(--line)}.photos img{width:100%;height:100%;object-fit:cover;display:block}
.photos:not(.multi) img{max-height:300px}.photos.multi{grid-template-columns:2fr 1fr;grid-auto-rows:120px}.photos.multi img.main{grid-row:span 2}
.cb{padding:16px 18px 18px}.cb h2{margin:0 0 10px;font-size:17px;line-height:1.3;color:var(--ink)}
.cb ul{list-style:none;margin:0;padding:0}.cb li{display:flex;gap:10px;margin:4px 0;font-size:14px;color:var(--ink2)}.cb li .e{width:22px;flex:none;text-align:center}.cb li span:last-child{min-width:0}
.pill{display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:600;margin-left:8px;vertical-align:2px;white-space:nowrap}
.v-Weak{background:#FDECEA;color:#B42318}.v-Potential{background:#FFF4DB;color:#8A5A00}.v-Strong{background:#E3F4EA;color:#16794A}
.btn{display:inline-block;margin-top:12px;padding:10px 18px;border-radius:7px;background:var(--brand);color:#fff;font:600 14px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;text-decoration:none;cursor:pointer}
summary.btn{list-style:none}summary.btn::-webkit-details-marker{display:none}
details[open]>summary.btn{background:var(--ink)}details>summary .t2{display:none}details[open]>summary .t1{display:none}details[open]>summary .t2{display:inline}
.paper{background:var(--card);color:var(--ink);padding:28px 26px 22px;margin-top:14px;border:1px solid var(--line);border-radius:8px}
.top{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:10px;border-bottom:2px solid var(--brand);font-size:12.5px;color:var(--muted)}.top b{color:var(--brand);font-weight:600}
.paper h1{margin:20px 0 2px;font-size:26px;line-height:1.15;text-wrap:balance}.sub{color:var(--muted);font-size:13.5px}.sub a{color:var(--brand)}
.verdict{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;margin:20px 0 6px;padding:16px 18px;border:1px solid var(--line);border-radius:8px;background:var(--soft)}
.verdict>div:first-child{min-width:0}.verdict h2{margin:0;font-size:17px}.verdict p{margin:4px 0 0;color:var(--ink2);font-size:14px}
.score{font:600 30px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap}.score span{font-size:13px;color:var(--muted)}
.paper h3{margin:24px 0 8px;font-size:14px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.facts{margin:0 0 8px;color:var(--ink2);font-size:14px}.facts b{color:var(--ink)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px}
.grid div{padding:10px 12px;border:1px solid var(--line);border-radius:6px;min-width:0}.grid span{display:block;font-size:12px;color:var(--muted)}
.grid b{font:600 14px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.tw{overflow-x:auto;margin:6px 0 4px;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:13px;min-width:480px}table.two{min-width:0}table.two td:last-child{text-align:right;white-space:nowrap}th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:var(--soft);font-weight:600;color:var(--ink);white-space:nowrap}td{color:var(--ink2)}tr:last-child td{border-bottom:0}td:not(:first-child){font-variant-numeric:tabular-nums}
.paper a{color:var(--brand);overflow-wrap:anywhere}
.small{font-size:12px;color:var(--muted);margin-top:16px}
.pfoot{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:16px;padding-top:10px;border-top:1px solid var(--line);font-size:11.5px;color:var(--muted)}
.foot{font-size:12px;margin:16px 0 0;color:var(--onground2)}.found{font-size:14px;font-weight:700;color:var(--onground);margin:18px 0 0}.found span{color:var(--brand)}
@media (max-width:640px){.paper{padding:20px 16px}.verdict{flex-direction:column}}
@media print{body{background:#fff;padding:0}.head h1,.head p,.head li,.foot,.found{color:#14161A}.card{border:1px solid var(--line);break-inside:avoid}.btn{display:none}.paper{border:0;padding:8px 0 0}}
</style></head><body><main class="wrap">
<div class="head">
  <div class="brandline">Deal Pro</div>
  <h1>${deals.length} deal${deals.length === 1 ? '' : 's'} for ${esc(clientName)}</h1>
  <p>${esc(summary || '')}</p>
  <p><b>What you asked for:</b> ${esc(criteriaText(details).replace(/\n/g, ' · '))}</p>
  <p style="border-left:4px solid #c8102e;padding:8px 12px;background:rgba(200,16,46,.08);border-radius:8px"><b>⚠️ To confirm:</b> ${esc(strategyCheck(details?.strategy))}</p>
  <ul>${deals.map((d, i) => `<li><b>Deal ${i + 1}: ${esc(d.title)}</b>, ${esc(d.area)}. ${esc(d.headline || d.price)}</li>`).join('')}</ul>
  <p>Prepared by ${esc(ownerName)} · ${date}. Tap <b>View deal pack</b> on any deal for the full numbers.</p>
</div>
${packs}
<p class="foot">Sold prices are Land Registry completions where given. End values, rents, refurbishment costs and figures marked (est.) are estimates, not valuations or quotes. Please do your own due diligence before you commit: survey, solicitor and legal checks, comparables, rental demand, licensing and planning. We don't carry out property viewings, so please view (or have someone you trust view) any property yourself. ${owner ? '' : 'This is a pre-NDA summary: addresses, listings and full evidence are shared once you\'d like to proceed.'}</p>
<p class="found">Found by <span>Deal Pro</span> · usedealpro.com</p>
</main></body></html>`;
}

/** Render the deal pack as a PDF using the bot's browser. Returns base64. */
export async function renderPackPdf(browser, data) {
  const page = await browser.newPage();
  try {
    await page.setContent(packHtml({ ...data, expanded: true }), { waitUntil: 'load' });
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    return Buffer.from(pdf).toString('base64');
  } finally {
    await page.close().catch(() => {});
  }
}
