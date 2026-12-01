import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tidyEmoji } from '../src/ai.js';
import { isRental } from '../src/broker.js';
import { loadJson, saveJson } from '../src/store.js';

test('emojis: never the same one you just used, and at most one per answer', () => {
  assert.deepEqual(tidyEmoji(['Ah okay 👍', 'I can help with that 😊', 'speak soon 🔥'], ['sounds good 👍']), ['Ah okay', 'I can help with that 😊', 'speak soon']);
  assert.deepEqual(tidyEmoji(['no emoji here'], []), ['no emoji here']);
  assert.deepEqual(tidyEmoji(['👍'], ['👍']), []);
});

test('rental enquiries are recognised (and rent-to-rent is not a rental)', () => {
  assert.ok(isRental({ strategy: 'Rental - rooms for clients' }));
  assert.ok(isRental({ lookingFor: 'bedrooms for monthly rent in London' }));
  assert.ok(!isRental({ strategy: 'R2R' }));
  assert.ok(!isRental({ strategy: 'Rent to rent / SA' }));
  assert.ok(!isRental({ strategy: 'BTL' }));
});

test('saved files survive a damaged write: the backup is used', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  const f = path.join(dir, 'leads.json');
  saveJson(f, { a: 1 });
  saveJson(f, { a: 2 });
  fs.writeFileSync(f, '{"a": 3'); // cut off mid-write
  assert.deepEqual(loadJson(f, {}), { a: 1 });
  assert.deepEqual(loadJson(path.join(dir, 'missing.json'), { none: true }), { none: true });
});

test('deal searches only re-run when what the client wants really changes', async () => {
  const { criteriaKey: k } = await import('../src/broker.js');
  assert.equal(k({ strategy: 'BTL', areas: 'London', budget: '£300k', finance: 'cash' }), k({ strategy: 'Buy to let', areas: 'london', budget: 'up to 300,000', finance: 'Cash buyer' }));
  assert.equal(k({ strategy: 'R2HMO', areas: 'Coventry, ideally CV1', budget: 'open' }), k({ strategy: 'Rent to rent HMO', areas: 'CV1 Coventry', budget: 'open/no specific budget' }));
  assert.notEqual(k({ strategy: 'BTL', areas: 'London', budget: '300k' }), k({ strategy: 'BTL', areas: 'London', budget: '500k' }));
  assert.notEqual(k({ strategy: 'BTL', areas: 'London' }), k({ strategy: 'HMO', areas: 'Leeds' }));
});

test('emoji with a skin tone is never cut in half', async () => {
  const { tidyEmoji } = await import('../src/ai.js');
  const out = tidyEmoji(['sounds good 👍🏽', 'speak shortly 🙏🏽'], []);
  assert.ok(!out.join(' ').match(/(^|[^\p{Extended_Pictographic}])\p{Emoji_Modifier}/u), out.join(' | '));
  assert.equal(out[0], 'sounds good 👍🏽');
  assert.equal(out[1], 'speak shortly');
  assert.deepEqual(tidyEmoji(['ok 🏽'], []), ['ok']);
});
