// The deal broker: turns an investor's criteria into a deal pack.
// The search is done by Claude Code on this Mac, which uses your Claude subscription
// (you sign in once with `claude`), with web search to find live UK listings.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEAL_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'Two or three sentences for the investor: what you found and how it matches their criteria.' },
    deals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'e.g. "3 bed terraced house". Never a street name, house number or building name.' },
          area: { type: 'string', description: 'Town and postcode district only, e.g. "Leeds LS9". Never a street or full postcode.' },
          price: { type: 'string', description: 'Asking price or monthly rent as advertised, e.g. "£95,000" or "£850 pcm"' },
          strategy: { type: 'string', description: 'The strategy this suits, e.g. "HMO", "BTL", "R2SA"' },
          keyFigures: {
            type: 'array',
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, value: { type: 'string' } },
              required: ['label', 'value'],
              additionalProperties: false,
            },
            description: 'Up to 5 figures that matter for the strategy (yield, cash flow, profit, ROI...). Mark estimates "(est.)".',
          },
          whyItFits: { type: 'string', description: 'One or two sentences on why it suits this investor.' },
          watchOut: { type: 'string', description: 'The main risk or thing to check. Empty if none.' },
          listingUrl: { type: 'string', description: 'The live listing page you checked.' },
          photos: {
            type: 'array',
            items: { type: 'string' },
            description: 'Up to 4 direct image URLs (jpg/png/webp) of this property, taken from the listing page (its photo gallery or og:image). Empty if you could not find any.',
          },
          source: { type: 'string', description: 'The website it is listed on.' },
        },
        required: ['title', 'area', 'price', 'strategy', 'keyFigures', 'whyItFits', 'watchOut', 'listingUrl', 'source', 'photos'],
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
export const criteriaKey = (details) =>
  ['lookingFor', 'strategy', 'areas', 'budget', 'finance']
    .map((k) => String(details[k] || '').toLowerCase().replace(/\s+/g, ' ').trim())
    .join('|');

export function isReady(details, config) {
  const need = config.broker?.requiredFields ?? ['strategy', 'areas', 'budget'];
  return need.every((f) => String(details[f] || '').trim());
}

function searchPrompt(details, { exclude = [], count = 6 }) {
  return `You are sourcing UK property investment deals for an investor. Find ${count} real, currently available properties that match their criteria.

THE INVESTOR'S CRITERIA:
${criteriaText(details)}

How to search:
- Use web search to find live listings on UK property sites: Rightmove, Zoopla, OnTheMarket, auction sites (EIG, Auction House, Allsop, SDL, iamsold) for purchases, and OpenRent, SpareRoom, Rightmove and Zoopla lettings for rent-to-rent or serviced accommodation.
- Open each listing page to confirm it is still available and the details are right. Leave out anything sold, let, under offer or that you could not open.
- From each listing page, collect up to 4 direct photo URLs of the property (the gallery images or the og:image), so the deal pack can show them.
- Stay within their budget and areas. If very little matches, widen to neighbouring areas and say so in the summary.
- If they're open on location ("anywhere", "UK-wide", "not fussed"), start with London and the commuter belt, which is our strongest area, then add other strong-yield areas that fit their budget.
- Work out the figures that matter for their strategy (yield, monthly cash flow, profit, ROI, money left in...). Use realistic local rents and costs and mark every estimate "(est.)". Never invent facts about a property.
${exclude.length ? `- They have already been sent these, so do not include them again:\n${exclude.map((u) => `  - ${u}`).join('\n')}\n` : ''}- If you genuinely cannot find any suitable live deals, return an empty "deals" list and explain why in the summary.`;
}

/**
 * Run the search with Claude Code (your Claude subscription). Resolves to { summary, deals }.
 * Throws an Error with a plain-English message if Claude Code isn't installed or signed in.
 */
export function searchDeals(config, details, { exclude = [] } = {}) {
  const b = config.broker ?? {};
  const args = [
    '-p', searchPrompt(details, { exclude, count: b.dealsPerPack ?? 6 }),
    '--output-format', 'json',
    '--json-schema', JSON.stringify(DEAL_SCHEMA),
    '--tools', 'WebSearch,WebFetch',
    '--allowedTools', 'WebSearch', 'WebFetch',
    '--no-session-persistence',
    ...(b.model ? ['--model', b.model] : []),
  ];
  // Run in an empty folder so Claude Code doesn't pick up any project's files or settings.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'deal-search-'));
  return new Promise((resolve, reject) => {
    execFile(b.claudePath || 'claude', args, { cwd, timeout: (b.searchTimeoutMinutes ?? 25) * 60_000, maxBuffer: 50 * 1024 * 1024 }, (err, stdout, stderr) => {
      fs.rmSync(cwd, { recursive: true, force: true });
      if (err && err.code === 'ENOENT') {
        return reject(new Error('Claude Code is not installed on this Mac. Install it with: npm install -g @anthropic-ai/claude-code — then run `claude` once and sign in with your Claude account.'));
      }
      let out;
      try {
        out = JSON.parse(stdout);
      } catch {
        const why = String(stderr || err?.message || '').trim().slice(0, 300);
        if (/log ?in|auth|credential|sign in/i.test(why)) {
          return reject(new Error('Claude Code is not signed in. Open Terminal, run `claude`, and sign in with your Claude account.'));
        }
        return reject(new Error(err?.killed ? 'The deal search took too long and was stopped.' : `The deal search failed: ${why || 'no output'}`));
      }
      if (out.is_error || !out.structured_output) {
        const msg = String(out.result || out.subtype || 'unknown error');
        if (/log ?in|auth|credential/i.test(msg)) return reject(new Error('Claude Code is not signed in. Open Terminal, run `claude`, and sign in with your Claude account.'));
        if (/limit|usage/i.test(msg)) return reject(new Error(`Your Claude subscription limit was reached: ${msg.slice(0, 200)}`));
        return reject(new Error(`The deal search failed: ${msg.slice(0, 300)}`));
      }
      const res = out.structured_output;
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
 * The deal pack as one self-contained HTML document (also used for the PDF).
 * Pre-NDA unless includeLinks: no addresses, street names, listing links, agents or websites.
 * Always ends with "Found by Deal Pro".
 */
export function packHtml({ clientName, ownerName, brand, details, summary, deals, includeLinks = false }) {
  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const cards = deals
    .map((d, i) => {
      const photos = d.photoData || [];
      return `<section class="deal">
  ${photos.length ? `<div class="photos${photos.length > 1 ? ' multi' : ''}">${photos.map((src, j) => `<img src="${src}" alt="Deal ${i + 1} photo ${j + 1}"${j === 0 ? ' class="main"' : ''}>`).join('')}</div>` : ''}
  <div class="body">
    <div class="tag">Deal ${i + 1}</div>
    <h2>${esc(d.title)}</h2>
    <div class="meta">${esc(d.area)} · ${esc(d.strategy)}</div>
    <div class="price">${esc(d.price)}</div>
    ${d.keyFigures?.length ? `<table>${d.keyFigures.slice(0, 5).map((f) => `<tr><td>${esc(f.label)}</td><td>${esc(f.value)}</td></tr>`).join('')}</table>` : ''}
    <p><b>Why it fits:</b> ${esc(d.whyItFits)}</p>
    ${d.watchOut ? `<p class="warn"><b>Check:</b> ${esc(d.watchOut)}</p>` : ''}
    ${includeLinks && d.listingUrl ? `<p class="link">${esc(d.source)}: ${esc(d.listingUrl)}</p>` : ''}
  </div>
</section>`;
    })
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Deals for ${esc(clientName)} · Deal Pro</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1d2433; background: #f3f6f8; margin: 0; }
  .wrap { max-width: 760px; margin: 0 auto; padding: 16px; }
  header { background: #0f6b5c; color: #fff; border-radius: 14px; padding: 18px; margin-bottom: 14px; }
  header .brand { font-weight: 800; letter-spacing: .06em; text-transform: uppercase; font-size: 12px; opacity: .9; }
  header h1 { margin: 6px 0 4px; font-size: 24px; line-height: 1.2; }
  header .sub { font-size: 13px; opacity: .85; }
  .card { background: #fff; border-radius: 12px; padding: 14px; margin-bottom: 12px; border: 1px solid #e2e8ee; }
  .criteria { white-space: pre-line; font-size: 14px; }
  .deal { background: #fff; border-radius: 14px; overflow: hidden; margin-bottom: 14px; border: 1px solid #e2e8ee; break-inside: avoid; }
  .photos { display: grid; gap: 3px; background: #e2e8ee; }
  .photos.multi { grid-template-columns: 2fr 1fr; grid-auto-rows: 120px; }
  .photos img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .photos:not(.multi) img { max-height: 320px; }
  .photos.multi img.main { grid-row: span 2; }
  .body { padding: 14px 16px 16px; }
  .tag { display: inline-block; background: #e3f1ee; color: #0f6b5c; font-weight: 700; font-size: 12px; padding: 2px 9px; border-radius: 999px; }
  h2 { font-size: 19px; margin: 8px 0 2px; }
  .meta { color: #5b6475; font-size: 14px; }
  .price { font-size: 21px; font-weight: 800; color: #0f6b5c; margin: 6px 0 8px; }
  table { border-collapse: collapse; width: 100%; margin: 4px 0 8px; font-size: 14px; }
  td { padding: 5px 0; border-bottom: 1px solid #eef2f5; } td:last-child { text-align: right; font-weight: 600; }
  p { margin: 6px 0; } .warn { color: #8a4b12; } .link { font-size: 12px; color: #5b6475; word-break: break-all; }
  .note { font-size: 13px; color: #5b6475; }
  .found { text-align: center; margin: 18px 0 8px; font-weight: 800; color: #0f6b5c; letter-spacing: .02em; font-size: 16px; }
  .found span { display: block; font-weight: 500; font-size: 12px; color: #7a8394; letter-spacing: 0; }
  @media print { body { background: #fff; font-size: 11pt; } .wrap { padding: 0; max-width: none; } header { border-radius: 8px; } .photos.multi { grid-auto-rows: 90px; } }
</style></head><body><div class="wrap">
  <header><div class="brand">${esc(brand || 'Deal Pro')}</div><h1>Deals for ${esc(clientName)}</h1><div class="sub">${deals.length} deal${deals.length === 1 ? '' : 's'} · prepared by ${esc(ownerName)} · ${date}</div></header>
  <div class="card criteria"><b>What you asked for</b>\n${esc(criteriaText(details))}</div>
  ${summary ? `<div class="card">${esc(summary)}</div>` : ''}
  ${cards}
  <div class="card note"><b>Please do your own due diligence</b> on any deal before you commit: survey, solicitor and legal checks, comparables, rental demand, licensing and planning. Figures marked (est.) are estimates based on typical local rents and costs. We don't carry out property viewings, so please view (or have someone you trust view) any property yourself. Availability can change quickly. This is a pre-NDA summary: full addresses and details are shared once you'd like to proceed with a deal.</div>
  <div class="found">Found by Deal Pro<span>usedealpro.com · any deal, anywhere, any strategy</span></div>
</div></body></html>`;
}

/** Render the deal pack as a PDF using the bot's browser. Returns base64. */
export async function renderPackPdf(browser, data) {
  const page = await browser.newPage();
  try {
    await page.setContent(packHtml(data), { waitUntil: 'load' });
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    return Buffer.from(pdf).toString('base64');
  } finally {
    await page.close().catch(() => {});
  }
}
