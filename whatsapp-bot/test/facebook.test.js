import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFacebook } from '../src/facebook.js';

test('groups: saved, validated, due when not posted within their interval', () => {
  const fb = createFacebook(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fb-')), 'f.json'));
  assert.throws(() => fb.save({ name: 'x', url: 'https://evil.com/groups/1' }), /group's link/);
  assert.throws(() => fb.save({ name: '' }), /name/);
  const g = fb.save({ name: 'UK HMO Investors', url: 'https://www.facebook.com/groups/123', type: 'hmo', everyDays: 7 });
  assert.equal(fb.dueIn(g), 0);
  fb.markPosted(g.id, 'post');
  assert.equal(fb.dueIn(fb.get(g.id)), 7);
  assert.equal(fb.save({ name: 'Odd', type: 'nonsense' }).type, 'general');
});
