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
