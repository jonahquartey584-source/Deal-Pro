import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWebhook, textFromApi, digitsOf } from '../src/cloud.js';

test('official WhatsApp: incoming messages and your phone-app replies (echoes) are read from webhooks', () => {
  const body = {
    entry: [{ changes: [
      { field: 'messages', value: { contacts: [{ wa_id: '447763349435', profile: { name: 'Mei' } }], messages: [{ from: '447763349435', id: 'wamid.1', timestamp: '1700000000', type: 'text', text: { body: 'Hi' } }] } },
      { field: 'smb_message_echoes', value: { message_echoes: [{ from: '447544856633', to: '447763349435', id: 'wamid.2', timestamp: '1700000001', type: 'text', text: { body: 'hey' } }] } },
    ] }],
  };
  const r = parseWebhook(body);
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].kind, r[0].chatNumber, r[0].name], ['in', '447763349435', 'Mei']);
  assert.deepEqual([r[1].kind, r[1].chatNumber], ['echo', '447763349435']);
});

test('official WhatsApp: text of captions, buttons and numbers in any format', () => {
  assert.equal(textFromApi({ type: 'image', image: { caption: 'the house' } }), 'the house');
  assert.equal(textFromApi({ type: 'interactive', interactive: { button_reply: { title: 'Yes' } } }), 'Yes');
  assert.equal(digitsOf('+44 7763 349435'), '447763349435');
  assert.equal(digitsOf('07763349435'), '447763349435');
  assert.equal(digitsOf('447763349435@c.us'), '447763349435');
});
