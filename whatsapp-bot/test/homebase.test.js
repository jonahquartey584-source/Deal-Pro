import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHomebase } from '../src/homebase.js';

// A pretend Qp Homebase CRM.
function fakePlanner() {
  const db = { businesses: [{ id: 'b1', name: 'Deal sourcing' }], contacts: [{ id: 'old1', name: 'Old Lead', phone: '+447700900001', businessId: 'b1', stage: 'lead', tags: ['whatsapp-bot'], followUp: '2026-11-29' }, { id: 'mine', name: 'My contact', businessId: 'b1', stage: 'lead', tags: [], followUp: '2026-11-29' }] };
  let n = 0;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const b = body ? JSON.parse(body) : {};
    const url = new URL(req.url, 'http://x');
    const j = (d) => (res.writeHead(200, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(d)));
    if (url.pathname === '/api/crm/dashboards') return j({ dashboards: [{ name: 'Deal sourcing', businessId: 'b1', planId: null }] });
    if (url.pathname === '/api/crm' && req.method === 'GET') {
      const biz = url.searchParams.get('business');
      return j(biz ? { contacts: db.contacts.filter((c) => c.businessId === biz) } : { businesses: db.businesses });
    }
    if (url.pathname === '/api/crm/businesses') return (db.businesses.push({ id: `b${++n + 1}`, name: b.name }), j({ id: `b${n + 1}` }));
    if (url.pathname === '/api/crm/contacts' && req.method === 'POST') return (db.contacts.push({ id: `c${++n}`, ...b }), j({ id: `c${n}` }));
    const m = url.pathname.match(/^\/api\/crm\/contacts\/([^/]+)$/);
    if (m && req.method === 'PATCH') return (Object.assign(db.contacts.find((c) => c.id === m[1]), b), j({ id: m[1] }));
    res.writeHead(404);
    res.end('{}');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, db, url: `http://127.0.0.1:${server.address().port}` })));
}

test('Qp Homebase: CRM only, no follow-up reminders, no duplicates, no junk numbers, Deal Pro separate', async () => {
  const { server, db, url } = await fakePlanner();
  const hb = createHomebase({ qpHomebase: { enabled: true, url, dashboard: 'Deal sourcing' } }, { log() {}, error() {} });
  // Same person twice (no contact id yet): one contact, updated.
  const a = await hb.upsertContact({}, { name: 'Mei', phone: '447763349435', notes: 'BTL', stage: 'new' });
  const b = await hb.upsertContact({}, { name: 'Mei', phone: '+44 7763 349435', notes: 'BTL London', stage: 'sent' });
  assert.equal(a, b);
  const mei = db.contacts.filter((c) => c.name === 'Mei');
  assert.equal(mei.length, 1);
  assert.equal(mei[0].followUp, undefined); // no My day reminder
  assert.equal(mei[0].stage, 'contacted');
  // A WhatsApp internal ID is not a phone number.
  await hb.upsertContact({}, { name: '54503940300889', phone: '54503940300889', notes: '', stage: 'new' });
  const junk = db.contacts.at(-1);
  assert.equal(junk.phone, undefined);
  assert.equal(junk.name, 'WhatsApp contact');
  // Deal Pro prospects go to their own CRM business.
  await hb.upsertContact({}, { name: 'Raul', phone: '447700900555', notes: 'Deal Pro prospect', crmStage: 'contacted', business: 'Deal Pro' });
  const dp = db.businesses.find((x) => x.name === 'Deal Pro');
  assert.ok(dp);
  assert.equal(db.contacts.at(-1).businessId, dp.id);
  // Old reminders the bot added are removed; yours are left alone.
  assert.equal(await hb.clearBotFollowUps(), 1);
  assert.equal(db.contacts.find((c) => c.id === 'old1').followUp, null);
  assert.equal(db.contacts.find((c) => c.id === 'mine').followUp, '2026-11-29');
  server.close();
});
