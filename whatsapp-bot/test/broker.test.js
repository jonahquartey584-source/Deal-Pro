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
