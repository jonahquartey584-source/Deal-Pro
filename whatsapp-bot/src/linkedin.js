// LinkedIn messages, handled like WhatsApp: the bot opens LinkedIn in its own browser on this Mac
// (you sign in once, in a window it opens), checks your inbox every couple of minutes, and gives
// each conversation to the same pipeline as WhatsApp (style, drafts, Claude searches, deal packs).
//
// It only ever answers people who message you (no cold outreach, no connection requests), types
// at a human pace and keeps to a low hourly limit, to stay well inside normal use. LinkedIn's
// terms don't allow automation, so there is always some risk to the account: it's off until you
// switch it on from the dashboard.
//
// Each conversation becomes a chat object shaped like a whatsapp-web.js chat, so the rest of the
// bot doesn't need to know which app a message came from. Chat IDs look like "li:<thread id>".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import puppeteer from 'puppeteer';
import { loadJson, saveJson } from './store.js';

const HOME = 'https://www.linkedin.com/messaging/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
/** A person's name only: LinkedIn rows also contain their headline and hidden button labels. */
export function cleanName(raw) {
  return String(raw || '')
    .replace(/Open the options list in your conversation with[\s\S]*$/i, '')
    .replace(/Status is (online|offline|reachable)[\s\S]*$/i, '')
    .split(/\n|\s{2,}| · | \| /)[0]
    .replace(/,\s*$/, '')
    .trim()
    .slice(0, 60);
}
const isLoginUrl = (u) => /\/(login|checkpoint|uas\/|authwall|signup)/.test(u);

/** Read the open conversation from the page: { me, title, messages: [{ name, time, other, fromMe, text }] } oldest first. */
export function readThreadInPage() {
  const me = (document.querySelector('img.global-nav__me-photo, img[class*="global-nav__me-photo"]')?.alt || '').trim().toLowerCase();
  // Each message bubble. LinkedIn renames things now and then, so match loosely.
  let events = [...document.querySelectorAll('.msg-s-event-listitem')];
  if (!events.length) events = [...document.querySelectorAll('[class*="msg-s-event-listitem"]')].filter((e) => !/__/.test([...e.classList].find((c) => c.startsWith('msg-s-event-listitem')) || '__'));
  const out = [];
  let name = '';
  let time = '';
  let anyOther = false;
  for (const ev of events) {
    const group = ev.closest('li') || ev.parentElement;
    const n = group?.querySelector('[class*="message-group__name"], [class*="message-group__profile-link"]')?.innerText?.trim();
    if (n) name = n;
    const t = group?.querySelector('[class*="message-group__timestamp"], time')?.innerText?.trim();
    if (t) time = t;
    const body = (ev.querySelector('[class*="event-listitem__body"]') || ev.querySelector('p'))?.innerText?.trim() || '';
    const other = [...ev.classList].some((c) => /--other$/.test(c));
    anyOther ||= other;
    const attachment = ev.querySelector('[class*="attachment"], a[href*="dms/"]') ? '[sent a file]' : '';
    if (!body && !attachment) continue;
    out.push({ name, time, other, text: body || attachment });
  }
  return {
    me,
    title: (document.querySelector('[class*="entity-lockup__entity-title"], #thread-detail-jump-target, [class*="thread__link-to-profile"]')?.innerText || '').trim(),
    messages: out.map((m) => ({ ...m, fromMe: anyOther ? !m.other : m.name.trim().toLowerCase() === me })),
  };
}

/**
 * Read the conversation list: [{ threadId, row, name, snippet, unread, sponsored, group }].
 * Rows LinkedIn doesn't give a link for get threadId '' and are opened by clicking (row number).
 */
export function readListInPage() {
  const pick = (el, sels) => {
    for (const sel of sels) {
      const t = el.querySelector(sel)?.innerText?.trim();
      if (t) return t;
    }
    return '';
  };
  const idFrom = (el) => {
    for (const a of [el.closest('a[href]'), ...el.querySelectorAll('a[href]')]) {
      const m = a?.getAttribute('href')?.match(/messaging\/thread\/([^/?#]+)/);
      if (m) return decodeURIComponent(m[1]);
    }
    const html = el.outerHTML.slice(0, 30000);
    const m = html.match(/msg_conversation:\(urn:li:fsd_profile:[^,]+,([^)]+)\)/) || html.match(/messaging\/thread\/([^/?#"&]+)/) || html.match(/\b(2-[A-Za-z0-9_=-]{16,})/);
    return m ? decodeURIComponent(m[1]) : '';
  };
  let rows = [...document.querySelectorAll('li.msg-conversation-listitem, .msg-conversations-container__conversations-list > li, [class*="msg-conversation-listitem"], [class*="msg-conversation-card"], [class*="convo-item"]')];
  if (!rows.length) rows = [...document.querySelectorAll('a[href*="/messaging/thread/"]')];
  if (!rows.length) {
    const box = document.querySelector('[class*="conversations-list"], [class*="msg-conversations-container"], [aria-label*="onversation list"], [aria-label*="onversations"]');
    if (box) rows = [...box.querySelectorAll('li')];
  }
  rows = [...new Set(rows.map((r) => r.closest('li') || r))].filter((r) => (r.innerText || '').trim());
  return rows.map((li, i) => {
    li.setAttribute('data-dealbot-row', String(i));
    const text = li.innerText || '';
    return {
      threadId: idFrom(li),
      row: i,
      name: (pick(li, ['[class*="participant-names"]', 'h3', '[class*="__title"]', '[class*="name"]']) || text.split('\n')[0].trim()).split('\n')[0].trim(),
      snippet: pick(li, ['[class*="message-snippet"]', '[class*="snippet"]', 'p']),
      unread: !!li.querySelector('[class*="unread"], .notification-badge--show') || /unread/i.test(li.className) || /\bunread\b/i.test(li.getAttribute('aria-label') || ''),
      sponsored: /\bSponsored\b/.test(text),
      group: li.querySelectorAll('[class*="facepile"] img').length > 1,
    };
  });
}

/** The shape of the page (tags and class names only: no names or message text), to fix the reader if LinkedIn changes. */
export function outlineInPage() {
  const root = document.querySelector('main') || document.body;
  const lines = [];
  const walk = (el, depth) => {
    if (lines.length > 1500 || depth > 14) return;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter((c) => !/^ember/.test(c)).slice(0, 4).join('.') : '';
    const href = el.getAttribute?.('href');
    lines.push(`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${href ? ` [href=${href.replace(/[?#].*/, '').slice(0, 60)}]` : ''}${el.getAttribute?.('aria-label') ? ' [aria]' : ''}`);
    for (const c of el.children) walk(c, depth + 1);
  };
  walk(root, 0);
  return `${location.pathname}\n${lines.join('\n')}`;
}

export function createLinkedIn({ dir, stateFile, getConfig, log = console, onThread = () => {}, onMine = () => {} }) {
  const cfg = () => getConfig().linkedin ?? {};
  let browser = null;
  let page = null;
  let state = 'off'; // off | starting | needs-login | ready | error
  let error = null;
  let me = '';
  let visible = false;
  let timer = null;
  let retry = null;
  let lastPoll = null;
  const saved = loadJson(stateFile, { seen: {}, snippets: {}, started: null });
  const save = () => saveJson(stateFile, saved);
  const names = new Map(); // threadId -> name
  const botSent = new Set(); // threadId|text sent by the bot
  const sentLog = []; // times of bot messages, for the hourly limit
  let chain = Promise.resolve(); // one page, so one thing at a time

  const queue = (fn) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };

  // Always the same normal (visible) Chrome window, minimised while it works. Switching between a
  // visible window and an invisible background browser made LinkedIn see two different browsers
  // and sign you out, so it never switches.
  async function launch() {
    await browser?.close().catch(() => {});
    fs.mkdirSync(dir, { recursive: true });
    visible = true;
    browser = await puppeteer.launch({
      headless: false,
      userDataDir: dir,
      defaultViewport: null,
      executablePath: process.env.CHROME_PATH || undefined,
      // Keep drawing the page while the window is minimised (Chrome otherwise pauses it, so the
      // conversation list never appears).
      args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', ...(process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [])],
    });
    browser.on('disconnected', () => {
      if (state !== 'off') {
        state = 'error';
        error = 'The LinkedIn browser closed. Use "Connect LinkedIn" on the dashboard to start it again.';
      }
    });
    page = (await browser.pages())[0] || (await browser.newPage());
  }

  /** Minimise (or bring back) the LinkedIn window. */
  async function windowState(windowState) {
    try {
      const session = await page.target().createCDPSession();
      const { windowId } = await session.send('Browser.getWindowForTarget');
      await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState } });
    } catch {
      // not important
    }
  }

  async function goHome() {
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(2500);
    return !isLoginUrl(page.url());
  }

  /** Start (or restart). Opens a visible window to sign in if needed. */
  async function start() {
    if (cfg().enabled !== true) {
      state = 'off';
      return;
    }
    state = 'starting';
    error = null;
    try {
      if (!browser?.connected) await launch();
      if (!(await goHome())) {
        await windowState('normal');
        await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded' }).catch(() => {});
        state = 'needs-login';
        log.log('LinkedIn: sign in in the window that just opened. The bot carries on once you are in.');
        for (let i = 0; i < 360 && state === 'needs-login'; i++) {
          await sleep(5000);
          const url = page.url();
          if (/linkedin\.com\/(feed|messaging|in\/|mynetwork)/.test(url) && !isLoginUrl(url)) break;
        }
        if (state !== 'needs-login') return;
        if (isLoginUrl(page.url())) {
          state = 'error';
          error = 'Not signed in to LinkedIn. Use "Connect LinkedIn" on the dashboard to try again.';
          return;
        }
        // Signed in: same window, just minimised, so LinkedIn keeps the session.
        await goHome();
      }
      await windowState('minimized');
      me = await page.$eval('img.global-nav__me-photo', (i) => i.alt).catch(() => '');
      state = 'ready';
      if (!saved.started) {
        saved.started = Date.now();
        save();
      }
      log.log(`LinkedIn: connected${me ? ` as ${me}` : ''}.`);
      schedulePoll(5_000);
    } catch (err) {
      state = 'error';
      error = `${err.message} (trying again in 5 minutes)`;
      log.error('LinkedIn:', err.message);
      // Internet blip or LinkedIn slow: try again quietly in the background.
      clearTimeout(retry);
      retry = setTimeout(() => cfg().enabled === true && state === 'error' && start(), 5 * 60_000);
      retry.unref?.();
    }
  }

  async function stop() {
    clearTimeout(timer);
    clearTimeout(retry);
    state = 'off';
    await browser?.close().catch(() => {});
    browser = null;
  }

  function schedulePoll(ms) {
    clearTimeout(timer);
    const every = (cfg().checkEverySeconds ?? 120) * 1000;
    timer = setTimeout(() => poll().finally(() => schedulePoll(every * (0.8 + Math.random() * 0.4))), ms ?? every);
    timer.unref?.();
  }

  async function openThread(threadId) {
    if (!page.url().includes(`/thread/${threadId}`)) {
      await page.goto(`${HOME}thread/${threadId}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    }
    await page.waitForSelector('.msg-s-message-list, .msg-s-message-list-content', { timeout: 20_000 });
    await sleep(1200);
    if (isLoginUrl(page.url())) throw Object.assign(new Error('signed out'), { signedOut: true });
  }

  /** Messages in a thread, shaped like whatsapp-web.js messages. */
  function shape(threadId, read) {
    const counts = new Map();
    return read.messages.map((m) => {
      const base = `${m.fromMe ? 'me' : 'them'}|${m.text}|${m.time}`;
      const n = (counts.get(base) || 0) + 1;
      counts.set(base, n);
      const id = `li_${hash(`${threadId}|${base}|${n}`)}`;
      saved.seen[id] ??= Date.now();
      return { id: { _serialized: id }, fromMe: m.fromMe, body: m.text, type: m.text === '[sent a file]' ? 'document' : 'chat', timestamp: Math.round(saved.seen[id] / 1000), author: m.name, hasMedia: false };
    });
  }

  async function readThread(threadId) {
    await openThread(threadId);
    const read = await page.evaluate(readThreadInPage);
    if (read.title) names.set(threadId, cleanName(read.title));
    return shape(threadId, read);
  }

  async function poll() {
    if (state !== 'ready' || cfg().enabled !== true) return;
    try {
      await queue(async () => {
        if (!(await goHome())) {
          state = 'needs-login';
          error = 'LinkedIn signed the bot out. Use "Connect LinkedIn" on the dashboard to sign in again.';
          return;
        }
        // Wait for the conversation list to appear (it loads after the page).
        await page
          .waitForFunction(() => document.querySelector('a[href*="/messaging/thread/"], [class*="msg-conversation-listitem"], [class*="msg-conversation-card"], [class*="conversations-list"] li'), { timeout: 25_000 })
          .catch(() => {});
        await sleep(1500);
        let list = (await page.evaluate(readListInPage)).slice(0, cfg().threadsToCheck ?? 12);
        // Rows without a link: open each one to learn its thread from the address bar.
        // Only rows that are unread or have changed, so the bot doesn't mark your other chats as read.
        for (const t of list.filter((x) => !x.threadId && (x.unread || saved.snippets[`row:${x.name}`] !== x.snippet))) {
          saved.snippets[`row:${t.name}`] = t.snippet;
          await page.click(`[data-dealbot-row="${t.row}"]`).catch(() => {});
          await sleep(1500);
          t.threadId = page.url().match(/messaging\/thread\/([^/?#]+)/)?.[1] || '';
        }
        list = list.filter((t) => t.threadId);
        if (!list.length) {
          const debugFile = path.join(path.dirname(stateFile), 'linkedin-debug.txt');
          fs.writeFileSync(debugFile, await page.evaluate(outlineInPage).catch(() => 'could not read the page'));
          const where = new URL(page.url()).pathname;
          error = /^\/messaging/.test(where)
            ? `Couldn't find your conversations on LinkedIn's messages page. The bot keeps trying. (A layout-only outline with no names or messages was saved to ${path.basename(debugFile)} in the bot folder.)`
            : `LinkedIn sent the bot to ${where} instead of your messages (a sign-in check or pop-up?). Press "Show window" and deal with it, then "Check now".`;
          log.error(`LinkedIn: couldn't read the inbox; page outline saved to ${debugFile}`);
          return;
        }
        error = null;
        const firstRun = !saved.snippets.__done;
        for (const t of list) {
          if (t.name) names.set(t.threadId, cleanName(t.name));
          const changed = saved.snippets[t.threadId] !== t.snippet;
          saved.snippets[t.threadId] = t.snippet;
          if (t.sponsored || t.group) continue;
          if (!t.unread && !changed) continue;
          if (firstRun && !t.unread) continue;
          const msgs = await readThread(t.threadId);
          const last = msgs.at(-1);
          if (!last) continue;
          const chatId = `li:${t.threadId}`;
          if (last.fromMe) {
            const key = `${t.threadId}|${last.body}`;
            if (botSent.has(key)) botSent.delete(key);
            else if (Date.now() - saved.seen[last.id._serialized] < 10 * 60_000) onMine(chatId, last.body); // you replied on LinkedIn yourself
            continue;
          }
          onThread({ chatId, name: names.get(t.threadId) || t.name || 'Someone on LinkedIn', firstRun, message: last });
        }
        saved.snippets.__done = true;
        const ids = Object.keys(saved.seen);
        if (ids.length > 5000) for (const id of ids.slice(0, ids.length - 4000)) delete saved.seen[id];
        save();
        lastPoll = new Date().toISOString();
      });
    } catch (err) {
      if (err.signedOut) state = 'needs-login';
      error = `Couldn't check LinkedIn: ${err.message}`;
      log.error('LinkedIn:', err.message);
    }
  }

  function underLimit() {
    const hourAgo = Date.now() - 3_600_000;
    while (sentLog.length && sentLog[0] < hourAgo) sentLog.shift();
    return sentLog.length < (cfg().maxMessagesPerHour ?? 15);
  }

  async function send(threadId, text) {
    if (state !== 'ready') throw new Error(`LinkedIn isn't connected (${state}).`);
    if (!underLimit()) throw new Error('LinkedIn hourly message limit reached; it will carry on later.');
    return queue(async () => {
      await openThread(threadId);
      const box = await page.waitForSelector('.msg-form__contenteditable', { timeout: 15_000 });
      await box.click();
      const lines = String(text).split('\n');
      for (const [i, line] of lines.entries()) {
        if (i) {
          await page.keyboard.down('Shift');
          await page.keyboard.press('Enter');
          await page.keyboard.up('Shift');
        }
        await page.keyboard.type(line, { delay: 25 + Math.random() * 30 });
      }
      await sleep(500 + Math.random() * 800);
      botSent.add(`${threadId}|${text.trim()}`);
      const button = await page.$('button.msg-form__send-button:not([disabled]), button.msg-form__send-btn:not([disabled])');
      if (button) await button.click();
      else await page.keyboard.press('Enter');
      await sleep(2000);
      const after = await page.evaluate(readThreadInPage);
      const sent = after.messages.slice(-4).some((m) => m.fromMe && m.text.trim() === text.trim());
      if (!sent) throw new Error("LinkedIn didn't show the message as sent");
      sentLog.push(Date.now());
      return true;
    });
  }

  async function sendFile(threadId, filePath) {
    if (state !== 'ready') throw new Error(`LinkedIn isn't connected (${state}).`);
    return queue(async () => {
      await openThread(threadId);
      const input = await page.$('.msg-form input[type="file"], input.msg-form__attachment-upload-input, input[type="file"][name="file"]');
      if (!input) throw new Error("couldn't find LinkedIn's attach button");
      await input.uploadFile(filePath);
      await sleep(4000);
      const button = await page.waitForSelector('button.msg-form__send-button:not([disabled]), button.msg-form__send-btn:not([disabled])', { timeout: 30_000 });
      await button.click();
      await sleep(3000);
      sentLog.push(Date.now());
      return true;
    });
  }

  /** A chat object that behaves like a whatsapp-web.js chat, for the rest of the bot. */
  function chat(chatId) {
    const threadId = chatId.replace(/^li:/, '');
    return {
      id: { _serialized: chatId },
      channel: 'linkedin',
      get name() {
        return names.get(threadId) || 'LinkedIn contact';
      },
      isGroup: false,
      archived: false,
      unreadCount: 0,
      fetchMessages: async ({ limit = 20 } = {}) => (await queue(() => readThread(threadId))).slice(-limit),
      sendStateTyping: async () => {},
      clearState: async () => {},
      sendMessage: (text) => send(threadId, text),
      sendFile: (file) => sendFile(threadId, file),
      getLabels: async () => [],
      getContact: async () => ({ name: names.get(threadId), pushname: names.get(threadId), number: '', isMyContact: false, isMe: false }),
    };
  }

  return {
    start,
    stop,
    chat,
    pollNow: () => poll(),
    /** Open a visible window to sign in (or re-sign in). */
    connect: () => start(),
    /** Bring the LinkedIn window up so you can see what it's doing (e.g. a sign-in check). */
    showWindow: () => windowState('normal'),
    status: () => ({ enabled: cfg().enabled === true, state: cfg().enabled === true ? state : 'off', error, me, lastPoll, visible }),
    isLinkedIn: (chatId) => String(chatId).startsWith('li:'),
    remember: (threadId, name) => names.set(threadId, cleanName(name)),
    /** LinkedIn conversations the bot knows, as [chatId, name] (so the chat can find people by name). */
    known: () => [...names].map(([threadId, name]) => [`li:${threadId}`, name]),
    profileDir: path.resolve(dir),
  };
}
