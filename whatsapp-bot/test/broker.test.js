import test from 'node:test';
import assert from 'node:assert/strict';
import { criteriaKey, isReady, packHtml } from '../src/broker.js';

test('a search only runs once strategy, areas and budget are known', () => {
  assert.ok(!isReady({ strategy: 'HMO', areas: 'Leeds' }, {}));
  assert.ok(isReady({ strategy: 'HMO', areas: 'Leeds', budget: '£150k' }, {}));
  assert.ok(isReady({ areas: 'Leeds' }, { broker: { requiredFields: ['areas'] } }));
});
test('criteria changes are noticed, small wording/case changes are not', () => {
  const a = { strategy: 'HMO', areas: 'Leeds', budget: '£150k' };
  assert.equal(criteriaKey(a), criteriaKey({ ...a, areas: ' leeds ', timeline: 'asap' }));
  assert.notEqual(criteriaKey(a), criteriaKey({ ...a, budget: '£200k' }));
});
test("the client's pack has no listing links; your copy does", () => {
  const data = { clientName: 'D', ownerName: 'J', details: { strategy: 'BTL' }, summary: 's', deals: [{ title: 't', area: 'a', price: '£1', strategy: 'BTL', keyFigures: [], whyItFits: 'w', watchOut: '', listingUrl: 'https://www.rightmove.co.uk/properties/1', source: 'Rightmove' }] };
  assert.ok(!packHtml(data).includes('rightmove.co.uk'));
  assert.ok(packHtml({ ...data, includeLinks: true }).includes('rightmove.co.uk'));
  assert.ok(!packHtml({ ...data, clientName: '<b>x</b>' }).includes('<b>x</b>'));
});

test('deal search covers every Deal Pro platform and the off-market pass', async () => {
  const { searchPrompt } = await import('../src/broker.js');
  const r2r = searchPrompt({ strategy: 'R2HMO', areas: 'Coventry CV1', budget: '£1,500 pcm' }, {});
  assert.match(r2r, /OpenRent/);
  assert.match(r2r, /Facebook Marketplace/);
  assert.match(r2r, /landlords letting direct/);
  const btl = searchPrompt({ strategy: 'BTL', areas: 'Leeds', budget: '£120k' }, {});
  assert.match(btl, /EIG Property Auctions/);
  assert.match(btl, /probate/);
  const com = searchPrompt({ strategy: 'Commercial supermarket-let', areas: 'Yorkshire', budget: '£700k' }, {});
  assert.match(com, /LoopNet/);
});

test('renting vs buying is told apart for the buy-only strategy', async () => {
  const { wantsToRent } = await import('../src/broker.js');
  for (const s of ['R2HMO', 'Rental - rooms for clients', 'Serviced Accommodation / Company-let takeovers', '5-7 bed HMO to lease for supported accommodation']) assert.equal(wantsToRent({ strategy: s }), true, s);
  for (const s of ['BTL', 'HMO purchase', 'BRRR', 'Commercial supermarket-let']) assert.equal(wantsToRent({ strategy: s }), false, s);
});

test('lease options and other routes to ownership are purchases, even run as SA', async () => {
  const { wantsToRent } = await import('../src/broker.js');
  for (const s of ['Lease option, run as serviced accommodation', 'Rent to buy', 'Purchase option for SA', 'Exchange with delayed completion']) assert.equal(wantsToRent({ strategy: s }), false, s);
});

test('Deal Pro search: the client\'s criteria become Deal Finder filters, and results become pack deals', async () => {
  const { dealProQuery, toDeals } = await import('../src/dealpro.js');
  const q = dealProQuery({ strategy: 'Lease option, serviced accommodation', areas: 'Anywhere in England', budget: 'Purchase price below 750k', finance: 'Mortgage' });
  assert.equal(q.filters.mode, 'buy');
  assert.equal(q.filters.max, 750000);
  assert.equal(q.filters.min, undefined);
  assert.ok(q.filters.loc.includes('Manchester'));
  assert.ok(q.sites.includes('Rightmove') && !q.sites.includes('OpenRent'));
  const r = dealProQuery({ strategy: 'R2HMO', areas: 'Coventry', budget: '£2,000 pcm', lookingFor: '4-5 bed house' });
  assert.equal(r.filters.mode, 'rent');
  assert.equal(r.filters.max, 2000);
  assert.equal(r.filters.beds, '4');
  const out = toDeals({
    listings: [
      { site: 'Rightmove', url: 'https://www.rightmove.co.uk/properties/1', title: '1 High St', type: 'Terraced house', beds: 3, area: 'Leeds', postcode: 'LS6 1AA', price: 200000, mode: 'buy', confirmed: true, photos: ['https://media.rightmove.co.uk/a.jpg'], signals: ['Price reduced'] },
      { site: 'Zoopla', url: 'https://www.zoopla.co.uk/for-sale/details/2', title: '2 Low Rd', type: 'Flat', beds: 2, area: 'Leeds', postcode: 'LS1 2BB', price: 150000, mode: 'buy', confirmed: true },
    ],
    ranking: { explanation: 'Two good options.', picks: [{ id: '1', score: 80, verdict: 'Strong', reason: 'Cheap', key_figure: 'Est. yield 8%' }] },
  }, { details: { strategy: 'BTL' }, exclude: [], count: 4 });
  assert.equal(out.summary, 'Two good options.');
  assert.equal(out.deals.length, 2);
  assert.equal(out.deals[0].listingUrl, 'https://www.zoopla.co.uk/for-sale/details/2');
  assert.equal(out.deals[0].verdict, 'Strong');
  assert.equal(out.deals[1].area, 'Leeds LS6');
  assert.ok(out.deals[1].watchOut.includes('Price reduced'));
  assert.equal(toDeals({ listings: [{ url: 'x', price: 1, confirmed: true }] }, { exclude: ['x'] }).deals.length, 0);
});

test('Deal Pro prospects get the owner script, in order', async () => {
  const { dealProScriptText } = await import('../src/ai.js');
  const t = dealProScriptText({ ownerName: 'Jonah' });
  assert.ok(t.indexOf('I just launched a system') < t.indexOf('here is the website'));
  assert.ok(t.indexOf('here is the website') < t.indexOf('half price'));
  assert.match(t, /usedealpro\.com/);
  assert.match(dealProScriptText({ ownerName: 'Jo', dealProScript: [{ step: 'Hi', text: 'Custom' }] }), /Custom/);
});

test('Deal Pro prospects: review link after they try it, and never a call', async () => {
  const fs = await import('node:fs');
  const t = (await import('../src/ai.js')).dealProScriptText({ ownerName: 'Jonah' });
  assert.match(t, /docs\.google\.com\/forms\/d\/e\/1FAIpQLSemCmLSeNBhgpWEVlAzL0MU8fcpoJxc3QSRULeMTRApGGKxYQ\/viewform/);
  assert.ok(t.indexOf('half price') < t.indexOf('docs.google.com/forms'));
  assert.doesNotMatch(t, /REVIEW_LINK|#review/);
  const src = fs.readFileSync(new URL('../src/ai.js', import.meta.url), 'utf8');
  assert.match(src, /NEVER offer a call, a walkthrough, a demo/);
  assert.doesNotMatch(src, /Offer to talk them through it on a quick call/);
});

test('Deal Pro: free to use, free week for a testimonial', async () => {
  const ai = await import('../src/ai.js');
  const t = ai.dealProScriptText({ ownerName: 'Jonah' });
  assert.match(t, /free week of the full version/);
  assert.match(t, /what email did you sign up/i);
  assert.match(t, /It is free to use/);
  assert.match(ai.businessFacts({ ownerName: 'Jonah', broker: { enabled: true } }), /FREE TO USE/);
});
