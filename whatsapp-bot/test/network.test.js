import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNetwork, needText } from '../src/network.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'net-')), 'n.json');

test('remembers people, merges what is new, never wipes what it knew', () => {
  const f = file();
  const n = createNetwork(f);
  let r = n.remember('a@c.us', { name: 'Ann', role: 'investor', investorProfile: { strategies: 'HMO', areas: 'Leeds', budget: '', finance: 'cash', openToJV: '', notes: '' } });
  assert.ok(r.changed.investor);
  r = n.remember('a@c.us', { role: 'other', investorProfile: { strategies: '', areas: '', budget: '£200k', finance: '', openToJV: '', notes: '' } });
  assert.equal(n.get('a@c.us').investor.strategies, 'HMO');
  assert.equal(n.get('a@c.us').investor.budget, '£200k');
  assert.equal(n.get('a@c.us').role, 'investor');
  // survives a restart
  assert.equal(createNetwork(f).get('a@c.us').investor.areas, 'Leeds');
});

test('an investor who later needs investment becomes "both"', () => {
  const n = createNetwork(file());
  n.remember('b@c.us', { name: 'Bo', role: 'investor', investorProfile: { strategies: 'BTL' } });
  const { person, changed } = n.remember('b@c.us', { role: 'seeking_investment', seeking: { need: '£50k for a refurb', amount: '£50k' } });
  assert.equal(person.role, 'both');
  assert.ok(changed.seeking);
  assert.ok(n.isSeeker(person) && n.isInvestor(person));
  assert.match(needText(person), /£50k for a refurb/);
});

test('matches are stored once per pair and offers are tracked', () => {
  const n = createNetwork(file());
  n.remember('s@c.us', { name: 'Sam', role: 'seeking_investment', seeking: { need: 'JV partner for HMO' } });
  n.remember('i@c.us', { name: 'Ivy', role: 'investor', investorProfile: { strategies: 'HMO' } });
  assert.deepEqual(n.investors('s@c.us').map((p) => p.id), ['i@c.us']);
  const m = n.addMatch({ seekerId: 's@c.us', investorId: 'i@c.us', score: 80, reason: 'HMO' });
  assert.equal(n.findMatch('s@c.us', 'i@c.us').id, m.id);
  assert.equal(n.offersTo('i@c.us').length, 0);
  n.updateMatch(m.id, { status: 'offered' });
  assert.equal(n.offersTo('i@c.us').length, 1);
  n.remove('s@c.us');
  assert.equal(n.matches().length, 0);
});
