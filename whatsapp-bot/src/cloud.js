// The official WhatsApp connection (WhatsApp Business Platform / Cloud API), used instead of
// WhatsApp Web when "whatsapp": { "mode": "cloud" } is set. It works with your number in
// "coexistence": you keep using the WhatsApp Business app on your phone, and the bot answers
// through Meta's official API, so WhatsApp has no reason to log you (or your phone) out.
//
// How messages flow:
//   people → WhatsApp → your mailbox site (/wa) → the bot collects them (/inbox) every few seconds
//   the bot → Meta (or 360dialog) API → people
//   your own replies from the phone app arrive as "echoes", so the bot knows you're texting.
//
// The API has no chat history, so the bot keeps its own copy of every message it sees
// (cloud-messages.<profile>.json, on this Mac only). This module behaves like a whatsapp-web.js
// Client (same events and methods the bot uses), so the rest of the bot doesn't change.
import { EventEmitter } from 'node:events';
import puppeteer from 'puppeteer';
import { loadJson, saveJson } from './store.js';

const KINDS = { text: 'chat', image: 'image', video: 'video', audio: 'ptt', voice: 'ptt', document: 'document', sticker: 'sticker', location: 'location', contacts: 'vcard', interactive: 'chat', button: 'chat' };
export const digitsOf = (v) => String(v ?? '').replace(/@.*$/, '').replace(/\D/g, '').replace(/^0(?=7\d{9}$)/, '44');
const chatIdOf = (n) => `${digitsOf(n)}@c.us`;

/** Turn one webhook body into simple records: { kind: 'in' | 'echo', chatNumber, name?, msg }. */
export function parseWebhook(body) {
  const out = [];
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      const names = Object.fromEntries((v.contacts ?? []).map((c) => [digitsOf(c.wa_id), c.profile?.name || '']));
      for (const m of v.messages ?? []) out.push({ kind: 'in', chatNumber: digitsOf(m.from), name: names[digitsOf(m.from)] || '', msg: m });
      for (const m of v.message_echoes ?? []) out.push({ kind: 'echo', chatNumber: digitsOf(m.to), name: '', msg: m });
    }
  }
  return out;
}

/** The text of an API message (caption for media, the chosen option for buttons). */
export function textFromApi(m) {
  switch (m.type) {
    case 'text':
      return m.text?.body ?? '';
    case 'image':
    case 'video':
    case 'document':
      return m[m.type]?.caption || (m.type === 'document' ? m.document?.filename || '' : '');
    case 'interactive':
      return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
    case 'button':
      return m.button?.text || '';
    case 'location':
      return [m.location?.name, m.location?.address].filter(Boolean).join(', ');
    default:
      return '';
  }
}

export function createCloudClient({ config, storeFile, log = console }) {
  const c = () => config().cloud ?? {};
  const provider = () => (c().provider || 'meta').toLowerCase();
  const token = () => (provider() === '360dialog' ? process.env.D360_API_KEY : process.env.WHATSAPP_TOKEN) || '';
  const base = () => c().apiBase || (provider() === '360dialog' ? 'https://waba-v2.360dialog.io' : `https://graph.facebook.com/${c().apiVersion || 'v23.0'}/${c().phoneNumberId}`);
  const headers = () => (provider() === '360dialog' ? { 'D360-API-KEY': token() } : { Authorization: `Bearer ${token()}` });

  const data = loadJson(storeFile, { chats: {}, cursor: '' }); // chatNumber -> { name, messages: [...] }
  let saveTimer;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveJson(storeFile, data), 1500);
  };

  const client = new EventEmitter();
  let polling = null;
  let lastOk = 0;
  let lastError = null;
  const ownerQueue = []; // alerts that couldn't reach you (WhatsApp's 24-hour rule): sent when you next message
  let templateSentAt = 0;

  client.isCloud = true;
  client.pupBrowser = null;
  client.ownerChatId = () => (c().ownerNumber ? chatIdOf(c().ownerNumber) : null);
  client.status = () => ({ lastOk, lastError, provider: provider(), mailbox: c().mailboxUrl || '' });

  // ---------- local message store ----------
  function chatRec(number) {
    data.chats[number] ??= { name: '', messages: [] };
    return data.chats[number];
  }
  function record(number, m) {
    const rec = chatRec(number);
    if (rec.messages.some((x) => x.id === m.id)) return false; // already have it (webhooks can repeat)
    rec.messages.push(m);
    if (rec.messages.length > 400) rec.messages.splice(0, rec.messages.length - 400);
    save();
    return true;
  }
  function toMsg(number, r) {
    const msg = {
      id: { _serialized: r.id },
      fromMe: r.fromMe,
      body: r.body,
      type: r.type,
      timestamp: r.ts,
      from: r.fromMe ? client.info?.wid?._serialized : chatIdOf(number),
      to: r.fromMe ? chatIdOf(number) : client.info?.wid?._serialized,
      isStatus: false,
      hasMedia: !!r.media,
      hasQuotedMsg: !!r.quoted,
      getChat: async () => chatObj(number),
      getContact: async () => contactOf(number),
      getQuotedMessage: async () => {
        for (const rec of Object.entries(data.chats)) {
          const q = rec[1].messages.find((x) => x.id === r.quoted);
          if (q) return toMsg(rec[0], q);
        }
        return null;
      },
    };
    return msg;
  }
  const contactOf = (number) => ({ name: data.chats[number]?.name || '', pushname: data.chats[number]?.name || '', number, isMyContact: false, isMe: false });
  function chatObj(number) {
    const rec = chatRec(number);
    const theirsSinceMine = () => {
      let n = 0;
      for (let i = rec.messages.length - 1; i >= 0 && !rec.messages[i].fromMe; i--) n++;
      return n;
    };
    return {
      id: { _serialized: chatIdOf(number) },
      get name() {
        return rec.name || `+${number}`;
      },
      isGroup: false,
      archived: false,
      get unreadCount() {
        return theirsSinceMine();
      },
      get timestamp() {
        return rec.messages.at(-1)?.ts || 0;
      },
      get lastMessage() {
        const r = rec.messages.at(-1);
        return r ? toMsg(number, r) : undefined;
      },
      fetchMessages: async ({ limit = 20 } = {}) => rec.messages.slice(-limit).map((r) => toMsg(number, r)),
      // "typing…" and blue ticks: WhatsApp shows them when the bot marks their last message as read.
      sendStateTyping: async () => {
        const lastIn = [...rec.messages].reverse().find((x) => !x.fromMe);
        if (!lastIn) return;
        await api('POST', '/messages', { messaging_product: 'whatsapp', status: 'read', message_id: lastIn.id, typing_indicator: { type: 'text' } }).catch(() => {});
      },
      clearState: async () => {},
      sendMessage: (content, opts) => client.sendMessage(chatIdOf(number), content, opts),
      getLabels: async () => [],
      getContact: async () => contactOf(number),
    };
  }

  // ---------- API ----------
  async function api(method, path, body, isForm = false) {
    const res = await fetch(base() + path, {
      method,
      headers: { ...headers(), ...(isForm || !body ? {} : { 'Content-Type': 'application/json' }) },
      body: isForm ? body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = out.error || {};
      const err = new Error(e.code === 131047 || /24 hours|re-engagement/i.test(e.message || '') ? 'It has been more than 24 hours since they last messaged, so WhatsApp only lets you reply from your phone (or with an approved template).' : `WhatsApp API: ${e.message || res.status}${e.code ? ` (code ${e.code})` : ''}`);
      err.code = e.code;
      err.windowClosed = e.code === 131047;
      throw err;
    }
    return out;
  }

  async function uploadMedia(media) {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', media.mimetype);
    form.append('file', new Blob([Buffer.from(media.data, 'base64')], { type: media.mimetype }), media.filename || 'file');
    const out = await api('POST', '/media', form, true);
    return out.id;
  }

  /** Send text or a MessageMedia (image or document) to a chat. Returns a message like whatsapp-web.js does. */
  client.sendMessage = async (chatId, content, opts = {}) => {
    const number = digitsOf(chatId);
    let payload;
    let body;
    let type = 'chat';
    if (typeof content === 'string') {
      body = content;
      payload = { type: 'text', text: { body: content.slice(0, 4096), preview_url: true } };
    } else {
      const id = await uploadMedia(content);
      const isImage = /^image\//.test(content.mimetype) && !opts.sendMediaAsDocument;
      body = opts.caption || '';
      type = isImage ? 'image' : 'document';
      payload = isImage ? { type: 'image', image: { id, ...(opts.caption ? { caption: opts.caption.slice(0, 1024) } : {}) } } : { type: 'document', document: { id, filename: content.filename || 'file', ...(opts.caption ? { caption: opts.caption.slice(0, 1024) } : {}) } };
    }
    let out;
    try {
      out = await api('POST', '/messages', { messaging_product: 'whatsapp', recipient_type: 'individual', to: number, ...payload });
    } catch (err) {
      // An alert for you that WhatsApp's 24-hour rule blocked: keep it, nudge you with a template, send it when you reply.
      if (err.windowClosed && chatId === client.ownerChatId()) {
        ownerQueue.push([content, opts]);
        if (c().alertTemplate && Date.now() - templateSentAt > 3_600_000) {
          templateSentAt = Date.now();
          await api('POST', '/messages', { messaging_product: 'whatsapp', to: number, type: 'template', template: { name: c().alertTemplate, language: { code: c().alertTemplateLanguage || 'en_GB' } } }).catch((e) => log.error('Alert template failed:', e.message));
        }
        log.error('Alert held until you next message the business number (WhatsApp 24-hour rule).');
        return { id: { _serialized: `queued-${Date.now()}` } };
      }
      throw err;
    }
    const r = { id: out.messages?.[0]?.id || `sent-${Date.now()}`, fromMe: true, body, type, ts: Math.floor(Date.now() / 1000), media: type !== 'chat' };
    record(number, r);
    const msg = toMsg(number, r);
    setImmediate(() => client.emit('message_create', msg));
    return msg;
  };

  client.getChats = async () => Object.keys(data.chats).map(chatObj);
  client.getChatById = async (chatId) => chatObj(digitsOf(chatId));
  client.getState = async () => (Date.now() - lastOk < 120_000 ? 'CONNECTED' : 'NO_MAILBOX');
  client.getContactById = async (id) => contactOf(digitsOf(id));

  // ---------- incoming (mailbox) ----------
  function handleItem(body) {
    for (const { kind, chatNumber, name, msg: m } of parseWebhook(body)) {
      if (m.type === 'reaction' || m.type === 'unsupported' || m.type === 'system' || !chatNumber) continue;
      const rec = chatRec(chatNumber);
      if (name) rec.name = name;
      const r = { id: m.id, fromMe: kind === 'echo', body: textFromApi(m), type: KINDS[m.type] || m.type, ts: Number(m.timestamp) || Math.floor(Date.now() / 1000), media: ['image', 'video', 'audio', 'document', 'sticker'].includes(m.type), quoted: m.context?.id || null };
      if (!record(chatNumber, r)) continue;
      const msg = toMsg(chatNumber, r);
      if (kind === 'echo') client.emit('message_create', msg); // you replied from your phone
      else {
        client.emit('message', msg);
        if (chatIdOf(chatNumber) === client.ownerChatId() && ownerQueue.length) flushOwner();
      }
    }
  }
  async function flushOwner() {
    const waiting = ownerQueue.splice(0);
    for (const [content, opts] of waiting) await client.sendMessage(client.ownerChatId(), content, opts).catch((e) => log.error('Held alert failed:', e.message));
  }

  async function poll() {
    const url = (c().mailboxUrl || '').replace(/\/+$/, '');
    if (!url) {
      lastError = 'No mailbox address set (cloud.mailboxUrl).';
      return;
    }
    try {
      const res = await fetch(`${url}/inbox`, { headers: { Authorization: `Bearer ${process.env.MAILBOX_KEY || ''}` }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 403) throw new Error('the mailbox refused the bot (check MAILBOX_KEY matches BOT_KEY on the mailbox site)');
      if (!res.ok) throw new Error(`mailbox answered ${res.status}`);
      const { items = [] } = await res.json();
      const done = [];
      for (const it of items) {
        try {
          handleItem(JSON.parse(it.body));
        } catch (err) {
          log.error('Mailbox item skipped:', err.message);
        }
        done.push(it.key);
      }
      if (done.length) await fetch(`${url}/inbox/done`, { method: 'POST', headers: { Authorization: `Bearer ${process.env.MAILBOX_KEY || ''}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ keys: done }), signal: AbortSignal.timeout(20_000) });
      lastOk = Date.now();
      lastError = null;
    } catch (err) {
      lastError = `Couldn't check the WhatsApp mailbox: ${err.message}`;
    }
  }

  client.initialize = async () => {
    const missing = [!token() && (provider() === '360dialog' ? 'D360_API_KEY' : 'WHATSAPP_TOKEN'), !process.env.MAILBOX_KEY && 'MAILBOX_KEY', provider() === 'meta' && !c().phoneNumberId && 'cloud.phoneNumberId', !c().businessNumber && 'cloud.businessNumber', !c().mailboxUrl && 'cloud.mailboxUrl'].filter(Boolean);
    if (missing.length) throw new Error(`Official WhatsApp isn't set up yet: missing ${missing.join(', ')} (see the README, "Official WhatsApp").`);
    const n = digitsOf(c().businessNumber);
    client.info = { wid: { _serialized: chatIdOf(n), user: n }, pushname: config().ownerName || 'Business' };
    // A browser in the background for deal-pack PDFs and chat pictures (no WhatsApp in it).
    client.pupBrowser = await puppeteer.launch({ headless: true, args: process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [] }).catch((err) => {
      log.error('PDF browser could not start:', err.message);
      return null;
    });
    await poll();
    client.emit('authenticated');
    client.emit('ready');
    clearInterval(polling);
    polling = setInterval(poll, (c().checkEverySeconds ?? 4) * 1000);
  };

  client.destroy = async () => {
    clearInterval(polling);
    saveJson(storeFile, data);
    await client.pupBrowser?.close().catch(() => {});
  };

  client._handleWebhookForTest = handleItem;
  return client;
}
