// The WhatsApp connection, in its own long-running program.
//
// Every time the bot restarted (after every update), WhatsApp had to log in again, and that is
// when WhatsApp tended to log everything out. So WhatsApp now lives here, separately: the bot
// starts this the first time it runs and then just connects to it. Restarting or updating the bot
// leaves this running and WhatsApp stays logged in. It only listens on this Mac (127.0.0.1) and
// only to the bot (a secret token in .wa-host.<profile>.json).
//
//   started by the bot automatically · stop it with:  npm run stop-whatsapp -- business
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import wweb from 'whatsapp-web.js';
import { profilePaths, readProfileArg, currentUserAgent, normalisePhone } from './src/login.js';

export const HOST_PROTOCOL = 1; // bump when the bot ↔ connection messages change
const { Client, LocalAuth, MessageMedia } = wweb;
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const paths = profilePaths(here, readProfileArg(args));
const hostFile = path.join(here, `.wa-host${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
const config = (() => {
  try {
    return JSON.parse(fs.readFileSync(paths.config, 'utf8'));
  } catch {
    return {};
  }
})();
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// One connection per number.
try {
  const other = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
  if (other.pid && other.pid !== process.pid) {
    process.kill(other.pid, 0);
    log(`WhatsApp connection already running (process ${other.pid}).`);
    process.exit(0);
  }
} catch {
  // none running
}

process.on('unhandledRejection', (err) => log('Ignored an error inside WhatsApp/Chrome:', String(err?.message || err).split('\n')[0]));
// Keep the Mac awake while WhatsApp is connected.
if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore', detached: true }).unref();

const QR_CODES_BEFORE_GIVING_UP = 5;
const executablePath = process.env.CHROME_PATH || undefined;
const linkPhone = normalisePhone(config.linkWithPhoneNumber);
const showWindow = args.includes('--show') || config.showWindow === true;
const client = new Client({
  authStrategy: new LocalAuth({ dataPath: paths.authDir, clientId: paths.clientId }),
  userAgent: await currentUserAgent(executablePath),
  qrMaxRetries: QR_CODES_BEFORE_GIVING_UP - 1,
  ...(linkPhone ? { pairWithPhoneNumber: { phoneNumber: linkPhone, showNotification: true } } : {}),
  puppeteer: { headless: !showWindow, defaultViewport: null, executablePath, args: process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [] },
});

// A Chrome left over from an earlier run (or an older bot version) can still hold WhatsApp's login
// folder, and then WhatsApp can't open ("The browser is already running for …"). Close it first.
const profileDir = path.resolve(paths.authDir, paths.clientId ? `session-${paths.clientId}` : 'session');
function freeProfile() {
  let freed = 0;
  try {
    const own = client.pupBrowser?.process?.()?.pid;
    const lines = execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n');
    for (const line of lines) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (!m || !m[2].includes(profileDir) || Number(m[1]) === own || Number(m[1]) === process.pid) continue;
      if (!/chrome|chromium/i.test(m[2])) continue;
      try {
        process.kill(Number(m[1]), 'SIGTERM');
        freed++;
      } catch {
        // already gone
      }
    }
  } catch {
    // ps not available
  }
  for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      fs.rmSync(path.join(profileDir, f), { force: true });
    } catch {
      // not there
    }
  }
  if (freed) log(`Closed ${freed} leftover Chrome process(es) that were holding WhatsApp's login.`);
  return freed;
}

let status = 'starting'; // starting | waiting-for-scan | linking | ready | needs-link | disconnected
let lastQr = null;
let lastCode = null;
let everLoggedIn = false;
let reopening = false;
let startingSince = Date.now();
let lastProgressAt = Date.now(); // the last sign WhatsApp is still loading (a new loading %, signing in…)
let loading = null; // { percent, message } while WhatsApp syncs after signing in
// This file's own fingerprint, so the bot can tell when it's running an older copy and restart it.
const CODE = crypto.createHash('sha1').update(fs.readFileSync(new URL(import.meta.url))).digest('hex').slice(0, 12);
const listeners = new Set();
function emit(event, data) {
  const line = `data: ${JSON.stringify({ event, data })}\n\n`;
  for (const res of listeners) res.write(line);
}

// ---------- plain-data versions of WhatsApp objects (sent to the bot) ----------
const serMsg = (m) =>
  m && {
    id: m.id?._serialized,
    chatId: m.id?.remote?._serialized || m.id?.remote || (m.fromMe ? m.to : m.from),
    fromMe: !!m.fromMe,
    body: m.body || '',
    type: m.type,
    timestamp: m.timestamp,
    from: m.from,
    to: m.to,
    author: m.author,
    isStatus: !!m.isStatus,
    hasMedia: !!m.hasMedia,
    hasQuotedMsg: !!m.hasQuotedMsg,
    filename: m._data?.filename || '', // documents: the file's name (e.g. "Sourcing agreement.pdf")
  };
const serChat = (c) => c && { id: c.id._serialized, name: c.name, isGroup: !!c.isGroup, archived: !!c.archived, unreadCount: c.unreadCount ?? 0, timestamp: c.timestamp ?? 0, lastMessage: serMsg(c.lastMessage) };
const serContact = (c) => c && { name: c.name, pushname: c.pushname, number: c.number, isMyContact: !!c.isMyContact, isMe: !!c.isMe };
const chat = (id) => client.getChatById(id);
const msgById = async (id) => {
  const m = await client.getMessageById(id);
  if (!m) throw new Error('message not found');
  return m;
};
const content = (c) => (typeof c === 'string' ? c : new MessageMedia(c.mimetype, c.data, c.filename));

// ---------- what the bot can ask for ----------
const calls = {
  hello: () => ({ protocol: HOST_PROTOCOL, code: CODE, loading, status, qr: status === 'waiting-for-scan' ? lastQr : null, code: status === 'waiting-for-scan' ? lastCode : null, info: client.info ? { wid: { _serialized: client.info.wid._serialized, user: client.info.wid.user }, pushname: client.info.pushname } : null, everLoggedIn }),
  getState: () => client.getState(),
  getChats: async () => (await client.getChats()).map(serChat),
  getChat: async (id) => serChat(await chat(id)),
  fetchMessages: async (id, limit) => (await (await chat(id)).fetchMessages({ limit })).map(serMsg),
  sendStateTyping: async (id) => (await chat(id)).sendStateTyping(),
  clearState: async (id) => (await chat(id)).clearState(),
  getLabels: async (id) => (await (await chat(id)).getLabels()).map((l) => ({ name: l.name })),
  getChatContact: async (id) => serContact(await (await chat(id)).getContact()),
  getMsgContact: async (id) => serContact(await (await msgById(id)).getContact()),
  getQuoted: async (id) => serMsg(await (await msgById(id)).getQuotedMessage()),
  sendMessage: async (id, c, opts) => serMsg(await client.sendMessage(id, content(c), opts || {})),
  deleteMessage: async (id, everyone) => {
    await (await msgById(id)).delete(everyone !== false);
    return true;
  },
  restart: () => {
    reopen('restarted from the bot');
    return true;
  },
  /** "I'm already signed in": check now. Already connected → tell the bot again; signed in on the page → catch up;
   *  otherwise reopen WhatsApp with the saved login (only shows a QR if there's no saved login). */
  recheck: async () => {
    if (status === 'ready') {
      emit('ready', calls.hello());
      return 'connected';
    }
    const seen = await pageSignedIn();
    if (seen?.chats && !seen.qr) {
      await checkSignedIn();
      return status === 'ready' ? 'connected' : 'signed-in';
    }
    reopen('checking whether you are signed in');
    return 'reopening';
  },
  openChat: async (id) => {
    await client.interface.openChatWindow(id);
    await client.pupPage?.bringToFront().catch(() => {});
    return true;
  },
  link: () => {
    everLoggedIn = false;
    reopen('linking');
    return true;
  },
  stop: () => {
    setTimeout(shutdown, 200);
    return true;
  },
};

// ---------- WhatsApp events → the bot ----------
client.on('qr', (qr) => {
  status = 'waiting-for-scan';
  lastQr = qr;
  emit('qr', qr);
});
client.on('code', (code) => {
  status = 'waiting-for-scan';
  lastCode = code;
  emit('code', code);
});
client.on('authenticated', () => {
  everLoggedIn = true;
  status = 'linking';
  lastProgressAt = Date.now();
  lastQr = lastCode = null;
  emit('authenticated');
});
client.on('auth_failure', (m) => emit('auth_failure', String(m)));
// While WhatsApp syncs after signing in (can take several minutes after a night offline), it reports a %.
client.on('loading_screen', (percent, message) => {
  lastProgressAt = Date.now();
  loading = { percent: Number(percent) || 0, message: String(message || '') };
  emit('loading', loading);
});
client.on('ready', () => {
  everLoggedIn = true;
  status = 'ready';
  loading = null;
  log(`WhatsApp connected as ${client.info?.pushname} (+${client.info?.wid?.user})`);
  emit('ready', calls.hello());
});
client.on('message', (m) => emit('message', serMsg(m)));
client.on('message_create', (m) => emit('message_create', serMsg(m)));
client.on('call', (c) => emit('call', { id: c.id, from: c.from, isVideo: !!c.isVideo, isGroup: !!c.isGroup, fromMe: !!c.fromMe, timestamp: c.timestamp }));
client.on('disconnected', (reason) => {
  log('WhatsApp disconnected:', reason);
  emit('disconnected', String(reason));
  if (!everLoggedIn || reason === 'LOGOUT') {
    // Logged out, or codes not scanned: wait for "Link WhatsApp" on the dashboard (never keep showing codes).
    status = 'needs-link';
    emit('needs-link', String(reason));
    client.destroy().catch(() => {});
    return;
  }
  status = 'disconnected';
  setTimeout(() => reopen('reconnecting'), 10_000);
});

let failures = 0;
async function reopen(why) {
  if (reopening) return;
  reopening = true;
  status = 'starting';
  startingSince = Date.now();
  lastProgressAt = Date.now();
  loading = null;
  log(`Opening WhatsApp (${why})…`);
  emit('starting', why);
  try {
    await client.destroy().catch(() => {});
    freeProfile();
    await new Promise((r) => setTimeout(r, 1500));
    await client.initialize();
    failures = 0;
  } catch (err) {
    status = 'disconnected';
    failures++;
    if (/already running/i.test(err.message) && freeProfile()) failures = Math.min(failures, 1);
    emit('error', `Couldn't open WhatsApp: ${err.message.split('\n')[0]}`);
    // Wait longer after each failure (30s, 1m, 2m … up to 10m), so it never floods the log.
    setTimeout(() => reopen('trying again'), Math.min(30_000 * 2 ** (failures - 1), 600_000));
  } finally {
    reopening = false;
  }
}
// Its Chrome window closed or crashed, or loading hangs: open it again by itself.
setInterval(() => {
  if (reopening || ['waiting-for-scan', 'needs-link'].includes(status)) return;
  if (client.pupBrowser && !client.pupBrowser.connected) reopen('the window was closed');
  // Opening: 3 minutes. Signed in and syncing: as long as it keeps making progress (up to 10 minutes with no
  // progress, 30 minutes in all), so a long sync after a night offline is never cut off and started again.
  else if (status === 'starting' && Date.now() - startingSince > 3 * 60_000) reopen('opening took too long');
  else if (status === 'linking' && (Date.now() - lastProgressAt > 10 * 60_000 || Date.now() - startingSince > 30 * 60_000)) reopen('loading stopped making progress');
}, 15_000).unref();

// Signed in, whatever way it happened: every 20 seconds, look at WhatsApp's own page. If it shows your chats
// (you're signed in) but the connection still says "scan the QR" / "linking", it catches up by itself:
// first it asks WhatsApp directly, and if the bot still hasn't been told after a minute, it reopens WhatsApp,
// which then loads straight in with the saved login (no QR needed).
let signedInSeenAt = 0;
async function pageSignedIn() {
  const page = client.pupPage;
  if (!page || page.isClosed?.()) return null;
  return page
    .evaluate(() => {
      const chats = !!document.querySelector('#pane-side, [aria-label="Chat list"], [data-testid="chat-list"], div[role="grid"][aria-label]');
      const qr = !!document.querySelector('canvas[aria-label], div[data-ref] canvas, [data-testid="qrcode"]');
      return { chats, qr };
    })
    .catch(() => null);
}
async function checkSignedIn() {
  if (reopening || status === 'ready') return (signedInSeenAt = 0);
  const seen = await pageSignedIn();
  if (!seen?.chats || seen.qr) return (signedInSeenAt = 0);
  if (!signedInSeenAt) {
    signedInSeenAt = Date.now();
    log(`WhatsApp's page shows you're signed in, but the connection still says "${status}": catching up.`);
    everLoggedIn = true;
    lastQr = lastCode = null;
    if (status !== 'linking') {
      status = 'linking';
      lastProgressAt = Date.now();
      emit('authenticated');
    }
    const state = await client.getState().catch(() => null);
    if (state === 'CONNECTED' && client.info?.wid) {
      status = 'ready';
      loading = null;
      log(`WhatsApp connected as ${client.info?.pushname} (+${client.info?.wid?.user})`);
      emit('ready', calls.hello());
    }
    return;
  }
  if (Date.now() - signedInSeenAt > 60_000) {
    signedInSeenAt = 0;
    reopen('signed in, but WhatsApp never said it was ready');
  }
}
setInterval(checkSignedIn, 20_000).unref();

// ---------- the local connection the bot uses ----------
const token = crypto.randomBytes(24).toString('hex');
const server = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(403);
    return res.end();
  }
  if (req.method === 'GET' && req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(`data: ${JSON.stringify({ event: 'hello', data: calls.hello() })}\n\n`);
    listeners.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    req.on('close', () => {
      clearInterval(ping);
      listeners.delete(res);
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/call') {
    let body = '';
    for await (const c of req) body += c;
    try {
      const { method, args: a = [] } = JSON.parse(body);
      if (!calls[method]) throw new Error(`unknown call ${method}`);
      const result = await calls[method](...a);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ result: result ?? null }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: err.message }));
    }
  }
  res.writeHead(404);
  res.end();
});
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(hostFile, JSON.stringify({ pid: process.pid, port: server.address().port, token, protocol: HOST_PROTOCOL, code: CODE, startedAt: new Date().toISOString() }), { mode: 0o600 });
  log(`WhatsApp connection running (process ${process.pid}).`);
});

async function shutdown() {
  log('Stopping the WhatsApp connection…');
  try {
    if (JSON.parse(fs.readFileSync(hostFile, 'utf8')).pid === process.pid) fs.rmSync(hostFile);
  } catch {
    // already gone
  }
  setTimeout(() => process.exit(0), 8000).unref();
  await client.destroy().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

freeProfile();
client.initialize().catch((err) => {
  log("Couldn't start WhatsApp:", err.message.split('\n')[0]);
  status = 'disconnected';
  emit('error', `Couldn't start WhatsApp: ${err.message.split('\n')[0]}`);
  if (/could not find chrome|browser was not found|executable doesn't exist/i.test(err.message)) {
    log('Run: npx puppeteer browsers install chrome');
    return;
  }
  setTimeout(() => reopen('trying again'), 30_000);
});
