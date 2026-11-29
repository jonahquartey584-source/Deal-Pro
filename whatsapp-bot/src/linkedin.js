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
const isLoginUrl = (u) => /\/(login|checkpoint|uas\/|authwall|signup)/.test(u);

/** Read the open conversation from the page: [{ key, name, fromMe, text, time }] oldest first. */
export function readThreadInPage() {
  const me = (document.querySelector('img.global-nav__me-photo')?.alt || '').trim().toLowerCase();
  const items = [...document.querySelectorAll('.msg-s-message-list__event, .msg-s-message-list-content > li')];
  const out = [];
  let name = '';
  let time = '';
  let anyOther = false;
  for (const li of items) {
    const n = li.querySelector('.msg-s-message-group__name, .msg-s-message-group__profile-link')?.innerText?.trim();
    if (n) name = n;
    const t = li.querySelector('.msg-s-message-group__timestamp, time')?.innerText?.trim();
    if (t) time = t;
    for (const ev of li.querySelectorAll('.msg-s-event-listitem')) {
      const body = ev.querySelector('.msg-s-event-listitem__body')?.innerText?.trim() || '';
      const other = ev.classList.contains('msg-s-event-listitem--other');
      anyOther ||= other;
      const attachment = ev.querySelector('.msg-s-event-listitem__attachment-item, .msg-s-event-with-indicator__attachment, a[href*="dms/"]') ? '[sent a file]' : '';
      if (!body && !attachment) continue;
      out.push({ name, time, other, text: body || attachment });
    }
  }
  return {
    me,
    title: (document.querySelector('.msg-entity-lockup__entity-title, #thread-detail-jump-target, .msg-thread__link-to-profile')?.innerText || '').trim(),
    messages: out.map((m) => ({ ...m, fromMe: anyOther ? !m.other : m.name.trim().toLowerCase() === me })),
  };
}

/** Read the conversation list: [{ threadId, name, snippet, unread }]. */
export function readListInPage() {
  return [...document.querySelectorAll('li.msg-conversation-listitem, .msg-conversations-container__conversations-list > li')]
    .map((li) => {
      const a = li.querySelector('a.msg-conversation-listitem__link, a[href*="/messaging/thread/"]');
      const id = (a?.getAttribute('href') || '').match(/thread\/([^/?#]+)/)?.[1] || '';
      const text = li.innerText || '';
      return {
        threadId: id,
        name: (li.querySelector('.msg-conversation-listitem__participant-names, .msg-conversation-card__participant-names')?.innerText || '').trim(),
        snippet: (li.querySelector('.msg-conversation-card__message-snippet, .msg-conversation-card__message-snippet-body')?.innerText || '').trim(),
        unread: !!li.querySelector('.msg-conversation-card__unread-count, .notification-badge--show') || /--unread/.test(li.innerHTML.slice(0, 2000)),
        sponsored: /\bSponsored\b/.test(text),
        group: li.querySelectorAll('.msg-facepile-grid__img, .presence-entity--size-1').length > 1,
      };
    })
    .filter((t) => t.threadId);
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

  async function launch(show) {
    await browser?.close().catch(() => {});
    fs.mkdirSync(dir, { recursive: true });
    visible = show;
    browser = await puppeteer.launch({
      headless: !show,
      userDataDir: dir,
      defaultViewport: show ? null : { width: 1280, height: 900 },
      executablePath: process.env.CHROME_PATH || undefined,
      args: process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [],
    });
    browser.on('disconnected', () => {
      if (state !== 'off') {
        state = 'error';
        error = 'The LinkedIn browser closed. Use "Connect LinkedIn" on the dashboard to start it again.';
      }
    });
    page = (await browser.pages())[0] || (await browser.newPage());
  }

  async function goHome() {
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await sleep(2500);
    return !isLoginUrl(page.url());
  }

  /** Start (or restart). Opens a visible window to sign in if needed. */
  async function start({ show = false } = {}) {
    if (cfg().enabled !== true) {
      state = 'off';
      return;
    }
    state = 'starting';
    error = null;
    try {
      await launch(show);
      if (!(await goHome())) {
        if (!visible) await launch(true);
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
        // Signed in: carry on hidden in the background.
        await launch(false);
        await goHome();
      }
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
    if (read.title) names.set(threadId, read.title);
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
        await page.waitForSelector('.msg-conversations-container__conversations-list, li.msg-conversation-listitem', { timeout: 20_000 }).catch(() => {});
        const list = (await page.evaluate(readListInPage)).slice(0, cfg().threadsToCheck ?? 12);
        if (!list.length) {
          error = "Couldn't read the LinkedIn inbox (the page may have changed). The bot will keep trying.";
          return;
        }
        error = null;
        const firstRun = !saved.snippets.__done;
        for (const t of list) {
          if (t.name) names.set(t.threadId, t.name);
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
    connect: () => start({ show: true }),
    status: () => ({ enabled: cfg().enabled === true, state: cfg().enabled === true ? state : 'off', error, me, lastPoll, visible }),
    isLinkedIn: (chatId) => String(chatId).startsWith('li:'),
    remember: (threadId, name) => names.set(threadId, name),
    profileDir: path.resolve(dir),
  };
}
