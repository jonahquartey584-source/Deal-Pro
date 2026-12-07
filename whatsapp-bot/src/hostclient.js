// The bot's side of the separate WhatsApp connection (wa-host.js). It starts the connection if it
// isn't running yet, then talks to it on this Mac. It looks and behaves like a whatsapp-web.js
// Client, so the rest of the bot doesn't change. Stopping or updating the bot leaves the WhatsApp
// connection (and its login) running.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import puppeteer from 'puppeteer';

export function createHostClient({ here, profile, show = false, log = console }) {
  const suffix = profile === 'default' ? '' : `.${profile}`;
  const hostFile = path.join(here, `.wa-host${suffix}.json`);
  const logFile = path.join(here, `wa-host${suffix}.log`);
  const client = new EventEmitter();
  client.isHost = true;
  client.pupBrowser = null; // a background browser for deal-pack PDFs and chat pictures only
  client.info = null;
  let conn = null; // { port, token }
  let stream = null;
  let connected = false;

  const readHost = () => {
    try {
      const h = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
      process.kill(h.pid, 0);
      return h;
    } catch {
      return null;
    }
  };

  async function call(method, ...args) {
    if (!conn) throw new Error('WhatsApp connection not running');
    const res = await fetch(`http://127.0.0.1:${conn.port}/call`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${conn.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, args }),
      signal: AbortSignal.timeout(120_000),
    });
    const out = await res.json();
    if (out.error) throw new Error(out.error);
    return out.result;
  }
  client.call = call;

  // ---------- turn plain data back into objects with the usual methods ----------
  const wrapContact = (c) => c || { name: '', pushname: '', number: '', isMyContact: false, isMe: false };
  function wrapMsg(m) {
    if (!m) return null;
    return {
      ...m,
      id: { _serialized: m.id, remote: m.chatId },
      getChat: async () => wrapChat(await call('getChat', m.chatId)),
      getContact: async () => wrapContact(await call('getMsgContact', m.id).catch(() => call('getChatContact', m.chatId))),
      getQuotedMessage: async () => wrapMsg(await call('getQuoted', m.id)),
    };
  }
  function wrapChat(c) {
    if (!c) return null;
    return {
      ...c,
      id: { _serialized: c.id },
      lastMessage: c.lastMessage ? wrapMsg(c.lastMessage) : undefined,
      fetchMessages: async ({ limit = 20 } = {}) => (await call('fetchMessages', c.id, limit)).map(wrapMsg),
      sendStateTyping: () => call('sendStateTyping', c.id),
      clearState: () => call('clearState', c.id),
      getLabels: () => call('getLabels', c.id),
      getContact: async () => wrapContact(await call('getChatContact', c.id)),
      sendMessage: (content, opts) => client.sendMessage(c.id, content, opts),
    };
  }
  const plainContent = (content) => (typeof content === 'string' ? content : { mimetype: content.mimetype, data: content.data, filename: content.filename });

  client.getChats = async () => (await call('getChats')).map(wrapChat);
  client.getChatById = async (id) => wrapChat(await call('getChat', id));
  client.sendMessage = async (id, content, opts) => wrapMsg(await call('sendMessage', id, plainContent(content), opts || {}));
  client.getState = () => call('getState');
  client.restartConnection = () => call('restart');
  client.link = () => call('link');
  client.recheck = () => call('recheck');
  /** Ask the connection where it really is and catch up (e.g. it's connected but the bot missed being told). */
  client.resync = async () => {
    const h = await call('hello');
    handle({ event: 'hello', data: h });
    return h.status;
  };
  client.stopConnection = () => call('stop');
  client.connected = () => connected;

  // ---------- start the connection if needed, then listen to it ----------
  async function ensureHost() {
    let h = readHost();
    // Running an older copy of the connection (from before an update)? Restart it so the update applies.
    // It stays signed in (the login is saved), so no QR code is needed.
    const code = crypto.createHash('sha1').update(fs.readFileSync(path.join(here, 'wa-host.js'))).digest('hex').slice(0, 12);
    if (h && h.code !== code) {
      log.log('Updating the WhatsApp connection to the new version (you stay signed in)…');
      try {
        await fetch(`http://127.0.0.1:${h.port}/call`, { method: 'POST', headers: { Authorization: `Bearer ${h.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'stop', args: [] }), signal: AbortSignal.timeout(5000) });
      } catch {}
      for (let i = 0; i < 40 && readHost(); i++) await new Promise((r) => setTimeout(r, 500));
      if (readHost()) try { process.kill(h.pid, 'SIGTERM'); } catch {}
      await new Promise((r) => setTimeout(r, 2000));
      h = readHost();
    }
    if (h) return h;
    log.log('Starting the WhatsApp connection (it keeps running when the bot restarts)…');
    const out = fs.openSync(logFile, 'a');
    const child = spawn(process.execPath, [path.join(here, 'wa-host.js'), profile === 'default' ? '' : profile, ...(show ? ['--show'] : [])].filter(Boolean), { cwd: here, detached: true, stdio: ['ignore', out, out], env: process.env });
    child.unref();
    for (let i = 0; i < 120 && !(h = readHost()); i++) await new Promise((r) => setTimeout(r, 500));
    if (!h) throw new Error(`the WhatsApp connection didn't start (see ${path.basename(logFile)})`);
    return h;
  }

  function handle({ event, data }) {
    if (event === 'hello') {
      if (data.info) client.info = data.info;
      client.emit('host-status', data.status);
      if (data.status === 'ready') {
        client.emit('authenticated');
        client.emit('ready');
      } else if (data.status === 'waiting-for-scan' && data.qr) client.emit('qr', data.qr);
      else if (data.status === 'waiting-for-scan' && data.code) client.emit('code', data.code);
      else if (data.status === 'needs-link') client.emit('needs-link', 'LOGOUT');
      return;
    }
    if (event === 'ready' && data?.info) client.info = data.info;
    if (event === 'message' || event === 'message_create') return client.emit(event, wrapMsg(data));
    // ("error" is renamed: an unhandled "error" event would stop the bot.)
    client.emit(event === 'error' ? 'host-error' : event, data);
  }

  async function listen() {
    try {
      const res = await fetch(`http://127.0.0.1:${conn.port}/events`, { headers: { Authorization: `Bearer ${conn.token}` } });
      if (!res.ok) throw new Error(`connection answered ${res.status}`);
      connected = true;
      stream = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await stream.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (line) {
            try {
              handle(JSON.parse(line.slice(6)));
            } catch (err) {
              log.error('WhatsApp connection event error:', err.message);
            }
          }
        }
      }
    } catch (err) {
      if (stopping) return;
      log.error('Lost the WhatsApp connection:', err.message);
    }
    connected = false;
    if (stopping) return;
    client.emit('disconnected', 'connection lost');
    // The connection program stopped (or restarted): start it again and reconnect.
    setTimeout(() => client.initialize().catch((e) => log.error('Reconnecting to WhatsApp failed:', e.message)), 5000);
  }

  let stopping = false;
  client.initialize = async () => {
    stopping = false;
    const h = await ensureHost();
    conn = { port: h.port, token: h.token };
    client.pupBrowser ??= await puppeteer.launch({ headless: true, args: process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [] }).catch(() => null);
    listen();
  };

  /** Stop the bot's side only: WhatsApp keeps running (and logged in). */
  client.destroy = async () => {
    stopping = true;
    await stream?.cancel().catch(() => {});
    await client.pupBrowser?.close().catch(() => {});
    client.pupBrowser = null;
  };

  return client;
}
