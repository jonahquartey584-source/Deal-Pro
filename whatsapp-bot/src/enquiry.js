// Enquiries on agents' websites (Rightmove, Zoopla, OnTheMarket, Rightbiz, an agency's own contact page).
// The bot uses its own Chrome window on this Mac, which you sign in to once (Rightmove only shows its
// "Email agent" form to signed-in users). It fills in the form like you would and keeps a screenshot
// of the sent form as proof. A few a day at most, never more than one per property per day.
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOGIN = 'https://www.rightmove.co.uk/login.html';
const isLogin = (u) => /\/(login|signin|sign-in|account\/login)/i.test(u);

/** Fill an enquiry form on the current page (runs in the browser). Returns what it did. */
export function fillFormInPage({ message, me }) {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const labelOf = (el) => {
    const id = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    return [id?.textContent, el.closest('label')?.textContent, el.getAttribute('aria-label'), el.placeholder, el.name, el.id, el.getAttribute('autocomplete')].filter(Boolean).join(' ').toLowerCase();
  };
  const set = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  };
  const textareas = [...document.querySelectorAll('textarea')].filter(visible);
  const box = textareas.sort((a, b) => b.offsetHeight * b.offsetWidth - a.offsetHeight * a.offsetWidth)[0];
  if (!box) return { ok: false, why: 'no message box on the page' };
  const form = box.closest('form') || document.body;
  const done = [];
  set(box, message);
  done.push('message');
  const [first, ...rest] = String(me.name || '').trim().split(/\s+/);
  for (const el of [...form.querySelectorAll('input')].filter(visible)) {
    const t = (el.type || 'text').toLowerCase();
    const l = labelOf(el);
    if (['hidden', 'submit', 'button', 'file', 'password', 'search'].includes(t)) continue;
    if (t === 'checkbox') {
      const marketing = /(market|newsletter|offer|mortgage|valuation|similar propert|alert|partner|third|news|updates|promot|keep me)/.test(l);
      if (el.required && !el.checked) el.click();
      else if (marketing && el.checked) el.click();
      continue;
    }
    if (t === 'radio') continue;
    if (el.value && el.value.trim()) continue; // already filled (signed in)
    const v = /first/.test(l) ? first : /(last|surname|family)/.test(l) ? rest.join(' ') : /(e-?mail)/.test(l) || t === 'email' ? me.email : /(phone|mobile|tel)/.test(l) || t === 'tel' ? me.phone : /post ?code/.test(l) ? me.postcode : /name/.test(l) ? me.name : /(company|organisation)/.test(l) ? me.company : '';
    if (v) {
      set(el, v);
      done.push(l.split(' ').slice(0, 3).join(' ') || t);
    }
  }
  // "I am a…" style choices: an investor if offered, else the first real option.
  for (const sel of [...form.querySelectorAll('select')].filter(visible)) {
    if (sel.value) continue;
    const opts = [...sel.options].filter((o) => o.value);
    const pick = opts.find((o) => /invest/i.test(o.text)) || opts.find((o) => /(other|landlord|buy)/i.test(o.text)) || opts[0];
    if (pick) {
      sel.value = pick.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      done.push(`chose "${pick.text.trim()}"`);
    }
  }
  const groups = {};
  for (const r of [...form.querySelectorAll('input[type=radio]')].filter(visible)) (groups[r.name] ??= []).push(r);
  for (const rs of Object.values(groups)) {
    if (rs.some((r) => r.checked)) continue;
    const pick = rs.find((r) => /invest/i.test(labelOf(r))) || rs.find((r) => /(other|landlord|buy|no\b)/i.test(labelOf(r))) || rs[0];
    pick.click();
  }
  const missing = [...form.querySelectorAll('input[required], textarea[required], select[required]')].filter((el) => visible(el) && el.type !== 'checkbox' && !String(el.value || '').trim()).map((el) => labelOf(el).split(' ').slice(0, 3).join(' '));
  if (missing.length) return { ok: false, why: `the form also needs: ${missing.join(', ')}`, done };
  const buttons = [...form.querySelectorAll('button, input[type=submit]')].filter(visible);
  const submit = buttons.find((b) => /(send|submit|enquir|email agent|request|contact)/i.test(b.textContent || b.value || '')) || buttons.find((b) => b.type === 'submit');
  if (!submit) return { ok: false, why: 'no send button on the form', done };
  submit.setAttribute('data-bot-submit', '1');
  return { ok: true, done };
}

/** Visible links and buttons on the page, numbered for the AI (runs in the browser). */
export function listOptionsInPage() {
  const out = [];
  let i = 0;
  for (const el of document.querySelectorAll('a[href], button, [role=button], input[type=button]')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!text) continue;
    const href = el.tagName === 'A' ? el.href : '';
    el.setAttribute('data-bot-opt', String(i));
    out.push({ i, key: `${text}|${href}`, text, href: href.slice(0, 160), button: el.tagName !== 'A' });
    i++;
    if (i >= 150) break;
  }
  return out;
}
/** Required fields still empty after the usual rules (runs in the browser). */
export function missingFieldsInPage() {
  const box = document.querySelector('textarea');
  const form = box?.closest('form') || document.body;
  return [...form.querySelectorAll('input[required], select[required], textarea[required]')]
    .filter((el) => !String(el.value || '').trim() && el.type !== 'checkbox')
    .map((el, i) => {
      el.setAttribute('data-bot-field', String(i));
      const id = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      return { i, label: [id?.textContent, el.placeholder, el.name, el.getAttribute('aria-label')].filter(Boolean).join(' / ').slice(0, 100), type: el.tagName === 'SELECT' ? 'select' : el.type, options: el.tagName === 'SELECT' ? [...el.options].map((o) => o.text.trim()).filter(Boolean).slice(0, 30) : [] };
    });
}
export function setFieldsInPage(vals) {
  for (const { i, value } of vals) {
    const el = document.querySelector(`[data-bot-field="${i}"]`);
    if (!el || !value) continue;
    if (el.tagName === 'SELECT') {
      const o = [...el.options].find((x) => x.text.trim().toLowerCase() === String(value).toLowerCase()) || [...el.options].find((x) => x.text.toLowerCase().includes(String(value).toLowerCase()));
      if (o) el.value = o.value;
    } else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

export function createEnquirer({ dir, shotsDir, log = console, me = () => ({}), choose = null, answer = null }) {
  const hasForm = async () => !!(await page.evaluate(() => [...document.querySelectorAll('textarea')].some((t) => t.getBoundingClientRect().width > 0)).catch(() => false));
  let browser = null;
  let page = null;
  let signedIn = null; // null = not checked
  const recent = new Map(); // url -> time sent
  let chain = Promise.resolve();
  const queue = (fn) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };

  async function open() {
    if (browser?.connected) return;
    fs.mkdirSync(dir, { recursive: true });
    browser = await puppeteer.launch({
      headless: false,
      userDataDir: dir,
      defaultViewport: null,
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', ...(process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [])],
    });
    browser.on('disconnected', () => {
      browser = null;
      page = null;
    });
    page = (await browser.pages())[0] || (await browser.newPage());
  }
  async function front(on) {
    try {
      const s = await page.target().createCDPSession();
      const { windowId } = await s.send('Browser.getWindowForTarget');
      await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: on ? 'normal' : 'minimized' } });
      if (on) await page.bringToFront();
    } catch {}
  }

  /** Open Rightmove's sign-in page in the bot's window so you can sign in once. */
  const signIn = () =>
    queue(async () => {
      await open();
      await front(true);
      await page.goto(LOGIN, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      signedIn = null;
      return 'A Chrome window has opened on Rightmove. Sign in there (or create a free account with your work email), then press "Check sign-in".';
    });

  /** Is the bot's window signed in to Rightmove? */
  const check = () =>
    queue(async () => {
      await open();
      await page.goto('https://www.rightmove.co.uk/user/shortlist.html', { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
      await sleep(1500);
      signedIn = !isLogin(page.url());
      if (signedIn) await front(false);
      return signedIn;
    });

  /** Send an enquiry about one listing. Returns { ok, message, proof }. */
  const enquire = (args) =>
    queue(async () => {
      try {
        return await enquireNow(args);
      } finally {
        await front(false);
      }
    });
  const enquireNow = async ({ url, message, label = '' }) => {
      if (!url) return { ok: false, message: 'no listing link' };
      const key = url.split('#')[0];
      if (Date.now() - (recent.get(key) || 0) < 86_400_000) return { ok: false, message: 'already enquired about this listing today' };
      await open();
      const id = (url.match(/rightmove\.co\.uk\/(?:commercial-property\/|properties\/)(\d+)/) || [])[1];
      let target = url;
      if (id) target = `https://www.rightmove.co.uk/property-for-sale/contactBranch.html?propertyId=${id}`;
      await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await sleep(2500);
      if (isLogin(page.url())) {
        signedIn = false;
        return { ok: false, needsSignIn: true, message: /rightmove/.test(target) ? 'the bot\'s browser isn\'t signed in to Rightmove (Diagnostics → Sign in to Rightmove)' : 'this site wants you signed in first' };
      }
      // No form yet: let the AI read the page and pick the link or button that leads to one (the listing's
      // "Email agent", the agency's own website, its Contact page…), a few steps at most.
      const tried = new Set();
      for (let step = 0; step < 5 && !(await hasForm()); step++) {
        // An obvious "Email agent / Enquire" button: use it without asking the AI.
        const obvious = await page.evaluate(() => {
          const el = [...document.querySelectorAll('a, button')].find((x) => x.getBoundingClientRect().width && !x.dataset.botTried && /^(email agent|request details|contact (the )?(agent|seller|broker|us)|enquire( now)?|send (an )?enquiry|make an enquiry)$/i.test((x.textContent || '').trim()));
          if (!el) return false;
          el.dataset.botTried = '1';
          el.click();
          return true;
        }).catch(() => false);
        if (obvious) {
          await sleep(3500);
          if (isLogin(page.url())) return { ok: false, needsSignIn: true, message: `${new URL(page.url()).hostname.replace(/^www\./, '')} wants you signed in first` };
          continue;
        }
        const options = await page.evaluate(listOptionsInPage).catch(() => []);
        const fresh = options.filter((o) => !tried.has(o.key));
        if (id && step === 0) fresh.unshift({ i: -2, key: 'listing', text: 'Open the property listing itself', href: url });
        if (!fresh.length || !choose) break;
        const pageText = await page.evaluate(() => document.body.innerText.slice(0, 2500)).catch(() => '');
        const pick = await choose({ goal: 'reach a form where I can send the estate agent (or landlord / seller) a written enquiry about this property', url: page.url(), title: await page.title().catch(() => ''), text: pageText, options: fresh.slice(0, 80) }).catch(() => null);
        const o = pick && fresh.find((x) => x.i === pick.index);
        if (!o) break;
        tried.add(o.key);
        const tabs = (await browser.pages()).length;
        if (o.i === -2) await page.goto(o.href, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
        else if (o.href && !/^(javascript:|#)/.test(o.href) && !o.button) await page.goto(o.href, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});
        else await page.evaluate((i) => document.querySelector(`[data-bot-opt="${i}"]`)?.click(), o.i).catch(() => {});
        await sleep(3500);
        // A link that opened a new tab: carry on there.
        const pages = await browser.pages();
        if (pages.length > tabs) page = pages.at(-1);
        if (isLogin(page.url())) return { ok: false, needsSignIn: true, message: `${new URL(page.url()).hostname.replace(/^www\./, '')} wants you signed in first (Diagnostics → Sign in to Rightmove opens the bot's browser: sign in to that site there too)` };
      }
      const hasBox = await hasForm();
      if (!hasBox) return { ok: false, message: 'couldn\'t find an enquiry form on the listing or the agent\'s website' };
      // Fields the usual rules can't fill: ask the AI what to put.
      const pre = await page.evaluate(fillFormInPage, { message, me: me() });
      if (!pre.ok && /needs:/.test(pre.why || '') && answer) {
        const fields = await page.evaluate(missingFieldsInPage).catch(() => []);
        const vals = fields.length ? await answer({ fields, me: me(), message }).catch(() => null) : null;
        if (vals?.length) await page.evaluate(setFieldsInPage, vals).catch(() => {});
      }
      const r = await page.evaluate(fillFormInPage, { message, me: me() });
      if (!r.ok) return { ok: false, message: `couldn't fill in the form: ${r.why}` };
      await sleep(1200);
      const before = page.url();
      await page.click('[data-bot-submit="1"]');
      await sleep(5000);
      const text = await page.evaluate(() => document.body.innerText.slice(0, 4000)).catch(() => '');
      const sent = /(thank you|thanks for|enquiry (has been )?sent|message (has been )?sent|we'?ve sent|has been sent|successfully sent|received your)/i.test(text) || page.url() !== before;
      const errorShown = /(please (enter|fill|select|complete)|is required|invalid)/i.test(text) && !sent;
      let proof = '';
      try {
        fs.mkdirSync(shotsDir, { recursive: true });
        proof = path.join(shotsDir, `enquiry-${Date.now()}.png`);
        await page.screenshot({ path: proof, fullPage: false });
      } catch {}
      if (!sent || errorShown) return { ok: false, message: 'the form didn\'t confirm it was sent', proof };
      recent.set(key, Date.now());
      log.log?.(`Enquiry sent: ${label || url}`);
      return { ok: true, message: `enquiry sent on ${new URL(page.url()).hostname.replace(/^www\./, '')}`, proof };
  };

  return {
    signIn,
    check,
    enquire,
    status: () => ({ open: !!browser?.connected, signedIn }),
    close: async () => {
      await browser?.close().catch(() => {});
      browser = null;
    },
  };
}
