// Personal WhatsApp auto-replier. Runs on your Mac, linked to your WhatsApp like WhatsApp Web.
// It learns how you text, replies to everyone like you would, and when something needs you
// it says "hold on" and sends the message to your homebase chat (default: "Qp Homebase").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-terminal';
import wweb from 'whatsapp-web.js';
import { decide, inList } from './src/rules.js';
import { learnStyle, learnClientAnswers, replyAsOwner, summarise, writeAsOwner, matchInvestors, readPerson, writeGroupPost, LEAD_FIELDS, reviewStage, waitingOnUs } from './src/ai.js';
import { createFacebook, GROUP_TYPES, GROUP_SEARCHES } from './src/facebook.js';
import { createNetwork, needText, investorText } from './src/network.js';
import { searchDeals, renderPackPdf, packHtml, embedPhotos, criteriaKey, criteriaText, isReady, isRental, wantsToRent } from './src/broker.js';
import { createHomebase } from './src/homebase.js';
import { createActivity } from './src/activity.js';
import { planTask, chooseEnquiryStep, answerFormFields, matchAgentReply } from './src/ai.js';
import { createInbox } from './src/inbox.js';
import { findWatermarks, readDealAddresses, readAgentContact, writeAgentEmail, RENTAL_FACT, tidyEmoji, controlAssistant, aiUsage, askQuick, openaiPaused, humanise, isAboutDeals, rewriteDraft } from './src/ai.js';
import { createLinkedIn, cleanName } from './src/linkedin.js';
import { createEnquirer } from './src/enquiry.js';
import { createCloudClient } from './src/cloud.js';
import { createMemory } from './src/memory.js';
import { createHostClient } from './src/hostclient.js';
import { createDrive } from './src/drive.js';
import { createPhotoCleaner } from './src/photos.js';
import { createEmail } from './src/email.js';
import { createDealPro } from './src/dealpro.js';
import { loadJson, saveJson } from './src/store.js';
import { startDashboard, HttpError } from './src/dashboard.js';
import QRCode from 'qrcode';
import OpenAI from 'openai';
import { execFile, execFileSync } from 'node:child_process';
import { renderChatPng } from './src/snapshot.js';
import { loadStyle, saveStyle, collectSamples, addSample, textOf, sample } from './src/style.js';
import { profilePaths, readProfileArg, currentUserAgent, saveAndOpenQr, removeQrImage, normalisePhone } from './src/login.js';

const { Client, LocalAuth, MessageMedia } = wweb;
const here = path.dirname(fileURLToPath(import.meta.url));
const paths = profilePaths(here, readProfileArg(process.argv.slice(2)));
// Only one copy of the bot per number: two copies would answer every message twice.
try {
  const other = Number(fs.readFileSync(paths.lock, 'utf8'));
  if (other && other !== process.pid) {
    process.kill(other, 0); // throws if that copy is no longer running
    // Make sure that process really is this bot (process numbers get reused after a restart).
    const cmd = execFileSync('ps', ['-p', String(other), '-o', 'command='], { encoding: 'utf8' }).trim();
    if (!/bot\.js/.test(cmd)) throw new Error('stale lock');
    console.error(`\nThe bot for this number is already running (process ${other}). Use that one, or stop it first: Ctrl + C in its window, or run:  kill ${other}\n`);
    process.exit(1);
  }
} catch {
  // no lock, or a stale one from a copy that has stopped
}
fs.writeFileSync(paths.lock, String(process.pid));
process.on('exit', () => {
  try {
    if (Number(fs.readFileSync(paths.lock, 'utf8')) === process.pid) fs.rmSync(paths.lock);
  } catch {
    // already gone
  }
});
// Started without "-- business" on a Mac where only the business number is set up: that would open a
// fresh, unlinked profile and ask you to link WhatsApp again. Stop and say so instead.
if (paths.profile === 'default' && !fs.existsSync(paths.config) && fs.existsSync(path.join(here, 'config.business.json'))) {
  console.error('\nYour bot is set up on the business profile. Start it with:\n\n  npm run show -- business\n\n(Without "-- business" it would open a separate, unlinked profile and ask you to link WhatsApp again.)\n');
  process.exit(1);
}
const CONFIG_PATH = paths.config;

// A stray error inside the WhatsApp library (e.g. "Could not load response body for this request"
// while WhatsApp Web loads) must never crash the bot: that closed Chrome every time it started.
let lastStrayError = '';
process.on('unhandledRejection', (err) => {
  const msg = err?.message || String(err);
  if (msg !== lastStrayError) console.error('Ignored an error inside WhatsApp/Chrome (the bot carries on):', msg.split('\n')[0]);
  lastStrayError = msg;
});
const STYLE_PATH = paths.style;
const BOT_TAG = '🤖'; // every note the bot sends you starts with this, so it never reacts to itself

// ---------- config ----------
function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const profileExample = path.join(here, `config.${paths.profile}.example.json`);
    const example = fs.existsSync(profileExample) ? profileExample : path.join(here, 'config.example.json');
    fs.copyFileSync(example, CONFIG_PATH);
    console.log(`Created ${path.basename(CONFIG_PATH)} from ${path.basename(example)} – edit it to customise the bot.`);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}
function saveConfig() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
}
let config = loadConfig();
// Settings from older versions that are now changed for everyone (your own edits are kept otherwise).
function migrateConfig() {
  const v = Number(config.configVersion) || 0;
  if (v >= 12) return;
  if (config.youTakeOverMinutes === undefined || config.youTakeOverMinutes === 15) config.youTakeOverMinutes = 3; // pause 3 min after you text
  if ((config.maxRepliesPerChatPerHour ?? 10) <= 10) config.maxRepliesPerChatPerHour = 20;
  if (Array.isArray(config.businessFacts)) {
    config.businessFacts = config.businessFacts.filter((f) => !/home or room to rent|rooms? to rent|for landlords/i.test(f));
    if (!config.businessFacts.some((f) => f.startsWith(RENTAL_FACT.slice(0, 40)))) config.businessFacts.splice(2, 0, RENTAL_FACT);
  }
  config.holdExpiresHours ??= 2;
  if (v < 4) {
    // The bot now manages every chat except those labelled Skip in WhatsApp Business.
    if (config.excludeList?.length) config._excludedBefore = config.excludeList;
    config.excludeList = [];
    config.unread = { ...(config.unread || {}), enabled: true, autoMaxAgeHours: Math.max(config.unread?.autoMaxAgeHours ?? 72, 168) };
    if (config.approval) config.approval.autoForEveryone = true;
  }
  if (v < 5) {
    // The AI now runs on your Claude subscription; OpenAI is only a cheap backup.
    config.ai = { ...(config.ai || {}), provider: 'claude', claudeModel: 'sonnet', claudeLightModel: 'haiku', openaiFallback: true, model: 'gpt-5-mini', fallbackModel: 'gpt-5-mini', effort: 'low' };
    // Deal searches share the Claude subscription with replies: Sonnet uses far less of your limit.
    if (config.broker && !config.broker.model) config.broker.model = 'sonnet';
  }
  if (v < 6) {
    // OpenAI first (cheap, good gpt-5-mini); your Claude subscription the moment OpenAI can't answer.
    config.ai = { ...(config.ai || {}), provider: 'openai', model: 'gpt-5-mini', lightModel: 'gpt-5-mini', claudeFallback: true, claudeModel: 'sonnet', claudeLightModel: 'haiku', effort: 'low' };
  }
  if (v < 8 && config.broker) {
    // Shorter, leaner deal searches (they use your Claude subscription).
    if ((config.broker.searchTimeoutMinutes ?? 35) > 20) config.broker.searchTimeoutMinutes = 20;
    config.broker.maxSearchesPerClientPerDay ??= 2;
    config.broker.maxSearchesPerDay ??= 6;
    if ((config.broker.dealsPerPack ?? 4) > 4) config.broker.dealsPerPack = 4;
  }
  if (v < 9 && config.broker && !config.broker.sourcingFee) {
    // How the sourcing fee works, so the bot can answer "how does your fee work?".
    config.broker.sourcingFee = "1-2% of the purchase price of the property. For rental / rent-to-rent deals it's a flat fee of £1,000-£2,000.";
  }
  if (v < 10 && config.broker && !config.broker.introducerFee) {
    // What someone earns for introducing a buyer (your own answer to this question).
    config.broker.introducerFee = "If the deal goes through, the sourcing fee is usually 1-2%, and they get 40% of what we make.";
  }
  if (v < 11) {
    // New strategy: source properties to BUY; brand-new clients who want to rent are pointed to Deal Pro.
    // Only clients who first message from now on (existing chats keep the old way).
    config.strategy = { buyOnly: true, buyOnlySince: new Date().toISOString(), ...(config.strategy || {}) };
  }
  if (v < 12 && !config.compliance) {
    config.compliance = "A sole trader (not a limited company), registered with the ICO (Information Commissioner's Office, for data protection) and a member of the Property Redress Scheme (PRS). Those are the only registrations: don't claim HMRC anti-money-laundering supervision, client money protection, professional indemnity insurance, Propertymark/NAEA/ARLA or a company number. If a client asks about any of those, say you'll come back to them on it and hold, so the owner answers.";
  }
  config.configVersion = 12;
  saveConfig();
  console.log('Settings updated for this version.');
}
migrateConfig();
fs.watchFile(CONFIG_PATH, { interval: 2000 }, () => {
  try {
    config = loadConfig();
    console.log('config.json reloaded');
  } catch (err) {
    console.error('config.json has an error, keeping the previous settings:', err.message);
  }
});

// ---------- state ----------
let style = loadStyle(STYLE_PATH);
let myId; // your own chat
let homebaseId; // where alerts go
const youRepliedAt = new Map(); // chatId -> Date you last typed there yourself
const waitingReason = new Map(); // chatId -> why it needs you (shown on the dashboard)
const waitingOnYou = new Map(); // chatId -> when the bot said "hold on" (it carries on by itself after holdExpiresHours)
const replyLog = new Map(); // chatId -> [timestamps of bot replies]
const lastFromThem = new Map(); // chatId -> their latest text (for learning from your own replies)
const botSends = new Set(); // "chatId|text" of messages the bot is sending (so they aren't mistaken for you)
const pending = new Map(); // chatId -> timer, so a burst of messages gets one reply
const schedule = loadJson(paths.schedule, {}); // chatId -> { dueAt, name, number }: replies waiting to go out (survives restarts)
const leads = loadJson(paths.leads, {}); // chatId -> last lead details posted to homebase
// Clients wrongly pointed to Deal Pro as renters who are really buying (e.g. lease options for SA): source for them again.
for (const L of Object.values(leads)) if (L.dealProReferral && !wantsToRent(L.details || {})) delete L.dealProReferral;
// A client who has had a deal pack belongs in "pack sent", not "getting criteria" (a failed re-search used to put them back).
for (const L of Object.values(leads)) if (L.stage === 'new' && (L.packs || []).length) L.stage = 'sent';
const reminders = new Map(); // chatId -> timer for "you still need to respond" reminders
const handled = loadJson(paths.handled, {}); // chatId -> id of the last incoming message already answered or drafted
const network = createNetwork(paths.network); // investors and people seeking investment, remembered
const facebook = createFacebook(paths.facebook); // Facebook groups you post in
const memory = createMemory(path.join(here, `memory${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`)); // what the bot has learned
const prospects = loadJson(paths.prospects, {}); // chatId -> { name, status, updatedAt }: chats labelled as Deal Pro prospects

/** The line that ends every Facebook post: your WhatsApp number. */
function contactLine() {
  if (config.facebook?.contactLine) return config.facebook.contactLine;
  const n = client.info?.wid?.user || '';
  const pretty = n.startsWith('44') && n.length === 12 ? `+44 ${n.slice(2, 6)} ${n.slice(6, 9)} ${n.slice(9)}` : n ? `+${n}` : '';
  return pretty ? `📲 WhatsApp me: ${pretty}` : '';
}
const matchTimers = new Map(); // seekerId -> timer (matching waits a moment so several updates make one run)
let scanState = { running: false, done: 0, total: 0, found: 0, at: null };
const botMedia = new Set(); // chats the bot is sending a file to (so it isn't mistaken for you replying)
const homebase = createHomebase(config); // the Qp Homebase planner app on this Mac
let searchChain = Promise.resolve(); // deal searches run one at a time
const searchProcs = new Map(); // run id -> the running Claude Code process (so it can be watched and stopped)
const activity = createActivity(paths.activity); // everything the bot does, for the dashboard
const drive = createDrive({ getConfig: () => config }); // Google Drive (through the Drive app on this Mac)
// Emails go from your own Gmail: "email.address" in the settings. If that's empty, the bot uses EMAIL_ADDRESS
// from Terminal, or your Deal Pro login if it's a Gmail address, and saves it in the settings.
if (!config.email?.address) {
  const fallback = [process.env.EMAIL_ADDRESS, config.dealPro?.email].map((x) => String(x || '').trim()).find((x) => /^[^\s@]+@(gmail|googlemail)\.com$/i.test(x) || (x === String(process.env.EMAIL_ADDRESS || '').trim() && /@/.test(x)));
  if (fallback) {
    config.email = { ...(config.email || {}), address: fallback, name: config.email?.name || config.ownerName || '' };
    saveConfig();
  }
}
const emailInstantly = () => config.email?.sendWithoutAsking !== false; // emails go straight out, no "yes" needed
const email = createEmail({ getConfig: () => config }); // emails from your own address (e.g. to agents)
const dealPro = createDealPro({ getConfig: () => config }); // deal searches through your Deal Pro account
/** Which search finds the deals: "claude" (your Claude subscription) or "dealpro" (Deal Pro's Deal Finder). */
const searchEngine = () => (config.broker?.searchEngine === 'dealpro' ? 'dealpro' : 'claude');
const engineName = (e = searchEngine()) => (e === 'dealpro' ? 'Deal Pro' : 'Claude');
// Pre-NDA: agent logos, watermarks and names in listing photos are blurred before any client sees them.
const photoCleaner = createPhotoCleaner({ config: () => config, findWatermarks, getBrowser: () => client.pupBrowser, dir: path.join(here, `photo-checks${paths.profile === 'default' ? '' : `-${paths.profile}`}`), log: console });
// Every message the bot itself sent, so "Learn from clients" only learns from what YOU wrote.
const botSentFile = path.join(here, `bot-sent${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
const normText = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const botSent = new Set(loadJson(botSentFile, []));
// The IDs of what the bot sent to each chat recently, so "delete the photos" can take them back.
const sentIdsFile = path.join(here, `sent-ids${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
const sentIds = loadJson(sentIdsFile, {});
function recordSent(chatId, msg, kind, meta = {}) {
  const id = msg?.id?._serialized || (typeof msg?.id === 'string' ? msg.id : null);
  if (!id || channelOf(chatId) !== 'whatsapp') return msg;
  (sentIds[chatId] ??= []).push({ id, kind, at: Date.now(), ...meta });
  sentIds[chatId] = sentIds[chatId].filter((x) => Date.now() - x.at < 3 * 86_400_000).slice(-60);
  saveJson(sentIdsFile, sentIds);
  return msg;
}
async function deleteForEveryone(id) {
  if (hostMode) return client.call('deleteMessage', id, true);
  const m = await client.getMessageById(id);
  if (!m) throw new Error('message not found');
  return m.delete(true);
}
for (const i of activity.list(500)) if (i.type === 'out') botSent.add(normText(String(i.text).replace(/^→ [^:]*: /, '').replace(/ {2}\(written by [^)]*\)$/, '')));
let botSentSave = null;
function rememberBotSent(text) {
  botSent.add(normText(text));
  clearTimeout(botSentSave);
  botSentSave = setTimeout(() => saveJson(botSentFile, [...botSent].slice(-5000)), 3000);
}
const searchRuns = loadJson(paths.searches, []); // every Claude deal search: when, for whom, result
const startedAt = new Date().toISOString();

// ---------- the pipeline never loses a client ----------
/** Where a client goes back to when a search stops: "pack sent" if they've had a pack, else "getting criteria". */
const restStage = (L) => ((L?.packs || []).length ? 'sent' : 'new');
const numDigits = (v) => String(v ?? '').replace(/@.*$/, '').replace(/\D/g, '');
/** Rebuild any client who has had a deal search or pack but is missing from the pipeline. */
function recoverLeads() {
  let restored = 0;
  for (const r of searchRuns) {
    if (!r.chatId || leads[r.chatId] || handled[`removed:${r.chatId}`]) continue;
    if (Object.values(leads).some((L) => L.aliases?.includes(r.chatId))) continue;
    leads[r.chatId] = { stage: 'new', packs: [], name: r.name, number: numDigits(r.chatId), details: { ...(r.criteria || {}) }, auto: true, updatedAt: r.finishedAt || r.startedAt, recovered: true };
    restored++;
  }
  for (const r of searchRuns) {
    const L = leads[r.chatId];
    if (!L?.recovered || r.status !== 'done' || !r.deals?.length) continue;
    if ((L.packs ?? []).some((p) => p.files?.client === r.files?.client)) continue;
    const sentAlert = [...alertsByNo.values()].find((t) => t.packFor === r.chatId && t.packFile === r.files?.client);
    if (sentAlert && !sentAlert.handled) continue; // still waiting for your approval
    L.packs = [...(L.packs ?? []), { at: r.finishedAt, files: r.files, deals: r.deals.map((d) => ({ title: d.title, area: d.area, price: d.price, url: d.url })) }];
    L.stage = 'sent';
    L.searchedKey = criteriaKey(L.details);
  }
  if (restored) {
    saveJson(paths.leads, leads);
    console.log(`Restored ${restored} client(s) to the pipeline from the deal search history.`);
  }
  return restored;
}

/**
 * WhatsApp sometimes gives the same person a new chat ID (e.g. 447…@c.us becomes …@lid). Find
 * their existing client record by phone number and move it to the new ID, so they stay in the pipeline.
 */
function adoptLead(chatId, number) {
  if (leads[chatId]) return leads[chatId];
  const d = numDigits(number);
  if (d.length < 8) return null;
  const oldId = Object.keys(leads).find((id) => id !== chatId && (numDigits(leads[id].number) === d || numDigits(id) === d));
  if (!oldId) return null;
  leads[chatId] = { ...leads[oldId], aliases: [...new Set([...(leads[oldId].aliases ?? []), oldId])] };
  delete leads[oldId];
  for (const k of ['', 'auto:']) if (handled[k + oldId] && !handled[k + chatId]) handled[k + chatId] = handled[k + oldId];
  for (const r of searchRuns) if (r.chatId === oldId) r.chatId = chatId;
  if (prospects[oldId] && !prospects[chatId]) (prospects[chatId] = prospects[oldId]), delete prospects[oldId];
  saveJson(paths.leads, leads);
  saveJson(paths.searches, searchRuns);
  saveJson(paths.handled, handled);
  activity.log('system', `${leads[chatId].name}'s chat changed ID in WhatsApp; kept them in the pipeline`, { chatId });
  return leads[chatId];
}
let waStatus = 'starting'; // starting | waiting-for-scan | linking | ready | disconnected
let lastQr = null;
let lastCode = null;
fs.mkdirSync(paths.packsDir, { recursive: true });
const alerts = new Map(); // alert message id -> target (so a swipe-reply in Qp Homebase finds it)
const alertsByNo = new Map(); // alert number -> { chatId, name, draft?, handled?, … }
let alertNo = 1;
// Alerts and drafts are saved, so they can still be approved after the bot restarts.
for (const t of loadJson(paths.alerts, [])) {
  if (t.handled && Date.now() - Date.parse(t.at) > 7 * 86_400_000) continue;
  alertsByNo.set(t.n, t);
  if (t.msgId) alerts.set(t.msgId, t);
  alertNo = Math.max(alertNo, t.n + 1);
}
const saveAlerts = () => saveJson(paths.alerts, [...alertsByNo.values()].slice(-500));
recoverLeads();
// Search fingerprints saved by older versions (exact wording) → the new one (meaning), so an update
// doesn't make every client look "changed" and start a search for all of them at once.
{
  let moved = 0;
  for (const L of Object.values(leads)) {
    if (L.searchedKey && L.searchedKey.split('|').length === 5) {
      L.searchedKey = criteriaKey(L.details || {});
      moved++;
    }
  }
  if (moved) saveJson(paths.leads, leads);
}
// LinkedIn names saved before names were cleaned up ("Name Director @ … Open the options list…").
{
  let fixed = 0;
  const tidy = (o, k = 'name') => {
    if (o?.[k] && /Open the options list|\n|Status is/i.test(o[k])) {
      o[k] = cleanName(o[k]);
      fixed++;
    }
  };
  for (const t of alertsByNo.values()) tidy(t);
  for (const L of Object.values(leads)) tidy(L);
  for (const p of Object.values(network.people())) tidy(p);
  if (fixed) {
    saveAlerts();
    saveJson(paths.leads, leads);
    network.save?.();
  }
}
// A search that was running when the bot stopped is marked as interrupted (it starts again by itself
// once WhatsApp is connected, because the client is still at "Searching").
for (const r of searchRuns) if (r.status === 'running') Object.assign(r, { status: 'failed', error: 'Interrupted because the bot stopped; it runs again automatically.', finishedAt: new Date().toISOString() });
saveJson(paths.searches, searchRuns);
const inbox = []; // messages since the last digest
let saveTimer;

// ---------- helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (text, n = 400) => (text.length > n ? text.slice(0, n) + '…' : text);
/** Wait for something, but never longer than `ms` (then use `fallback`), so one stuck chat can't block everything. */
const within = (ms, promise, fallback) => Promise.race([Promise.resolve(promise).catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);
const replyProblems = new Map(); // chatId -> { name, error, at }: chats the bot is trying but failing to answer
let keyAlertAt = 0;
const rand = ([min, max]) => (min + Math.random() * (max - min)) * 1000;

function describe(msg) {
  if (['ptt', 'audio'].includes(msg.type)) {
    const said = handled[`vn:${msg.id?._serialized}`];
    if (said) return `[sent a voice note, which says:] ${said}`;
  }
  const text = textOf(msg);
  if (text) return text;
  const kinds = { image: 'a photo', video: 'a video', ptt: 'a voice note', audio: 'audio', document: 'a document', sticker: 'a sticker', location: 'a location', vcard: 'a contact' };
  const label = `[sent ${kinds[msg.type] ?? msg.type}${msg.filename || msg._data?.filename ? ` "${msg.filename || msg._data.filename}"` : ''}]`;
  return msg.body ? `${label} ${msg.body}` : label;
}

function saveStyleSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveStyle(STYLE_PATH, style), 5000);
}

async function tellMe(text) {
  const to = homebaseId || myId;
  if (!to) return null;
  return client.sendMessage(to, `${BOT_TAG} ${text}`);
}

/** Send to a contact as the bot (with typing and a human-ish delay). */
/** True if this exact text was already sent to this chat recently (so it isn't sent twice). */
async function alreadySent(chat, text) {
  const windowSec = (config.duplicateWindowHours ?? 6) * 3600;
  const recent = await chat.fetchMessages({ limit: 20 }).catch(() => []);
  const norm = (t) => String(t || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const words = (t) => new Set(norm(t).replace(/[^a-z0-9£ ]/g, ' ').split(' ').filter((w) => w.length > 2));
  const mine = words(text);
  // The same message, or one that says nearly the same thing, sent recently in this chat.
  const similar = (body) => {
    const theirs = words(body);
    if (mine.size < 4 || theirs.size < 4) return false;
    let shared = 0;
    for (const w of mine) if (theirs.has(w)) shared++;
    return shared / Math.min(mine.size, theirs.size) >= 0.7;
  };
  return recent.some((m) => m.fromMe && Date.now() / 1000 - m.timestamp < windowSec && (norm(m.body) === norm(text) || (Date.now() / 1000 - m.timestamp < 3 * 3600 && similar(m.body))));
}

// One reply at a time per chat: a second one waits until the first has gone out (no double answers).
const replying = new Set();

// Deal Pro is mentioned once per client: after that, only if they ask about it.
const DEAL_PRO = /deal\s?pro|usedealpro/i;
function dealProMentioned(chatId, recent = []) {
  if (handled[`dealpro:${chatId}`]) return true;
  if (recent.some((m) => m.fromMe && DEAL_PRO.test(m.body || ''))) {
    handled[`dealpro:${chatId}`] = Date.now();
    return true;
  }
  return false;
}
/** Take Deal Pro out of a reply if it's already been mentioned and they didn't ask about it. */
/** The testimonial form link (and the old review link). */
const reviewLinkRe = () => new RegExp(['docs\\.google\\.com\\/forms', 'forms\\.gle\\/', 'usedealpro\\.com\\/#review', config.reviewLink && config.reviewLink.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')].filter(Boolean).join('|'), 'i');
/**
 * The review / testimonial form only goes to Deal Pro prospects who have used Deal Pro and given their
 * feedback, and only once: anywhere else the sentence with the link is taken out.
 */
function withoutReviewLink(messages, chatId, recent, prospect) {
  const re = reviewLinkRe();
  if (!messages?.some((m) => re.test(m))) return messages;
  const p = prospects[chatId];
  const alreadySent = p?.reviewAskedAt || recent.some((m) => m.fromMe && re.test(m.body || ''));
  if (prospect && p?.feedbackAt && !alreadySent) return messages;
  return messages
    .map((m) => (re.test(m) ? m.split(/(?<=[.!?🙏])\s+|\n+/).filter((sentence) => !re.test(sentence)).join(' ').trim() : m))
    .filter(Boolean);
}

function withoutRepeatDealPro(messages, chatId, recent, latest, prospect) {
  if (prospect || DEAL_PRO.test(latest || '') || !dealProMentioned(chatId, recent)) return messages;
  return messages
    .map((m) => m.split(/(?<=[.!?])\s+/).filter((sentence) => !DEAL_PRO.test(sentence)).join(' ').trim())
    .filter(Boolean);
}

/**
 * How long a person takes to type this: a quick phone typist (about 6-7 characters a second,
 * a little faster than average), with natural variation, never longer than about 20 seconds.
 */
function typingMs(text) {
  const perSecond = 6 + Math.random() * 1.5;
  return Math.round(Math.min(Math.max((text.length / perSecond) * 1000, 1200), 20_000) * (0.9 + Math.random() * 0.2));
}

/**
 * Send to a contact as the bot: reads, shows "typing…" for as long as a person would take, then sends.
 * If you send something in that chat while it's typing, it stops and doesn't send.
 * opts.readMs: a pause before typing (reading their message). Returns true if sent.
 */
async function botSend(chat, rawText, opts = {}) {
  // Never send skin-tone emojis (🏽 etc.): plain 👍 only, so nothing shows up as a coloured square.
  const text = rawText.replace(/\p{Emoji_Modifier}/gu, '').trim();
  const chatId = chat.id._serialized;
  if (!text) return false;
  if (await alreadySent(chat, text)) {
    activity.log('system', `Didn't send a duplicate to ${chat.name || 'them'}: "${clip(text, 80)}" was already sent recently`, { chatId });
    return false;
  }
  const began = Date.now();
  const youTyped = () => (youRepliedAt.get(chatId)?.getTime() || 0) > (opts.since ?? began);
  if (opts.readMs) await sleep(opts.readMs);
  let left = typingMs(text);
  while (left > 0) {
    if (youTyped()) break;
    await chat.sendStateTyping().catch(() => {}); // the typing dot lasts ~25s, so refresh it
    const step = Math.min(left, 8000);
    await sleep(step);
    left -= step;
  }
  await chat.clearState?.().catch(() => {});
  if (youTyped()) {
    activity.log('system', `You started texting ${chat.name || 'them'} yourself, so the bot didn't send: "${clip(text, 80)}"`, { chatId });
    return false;
  }
  botSends.add(`${chatId}|${text}`);
  recordSent(chatId, await chat.sendMessage(text), 'message');
  rememberBotSent(text);
  if (DEAL_PRO.test(text)) handled[`dealpro:${chatId}`] = Date.now();
  activity.log('out', `→ ${chat.name || 'them'}: ${text}${opts.writtenBy ? `  (written by ${opts.writtenBy})` : ''}`, { chatId });
  return true;
}

/** Reply to everyone automatically (saved contacts too). Off with "approval": { "autoForEveryone": false }. */
const everyoneAuto = () => config.approval?.autoForEveryone !== false;

/** The bot said "hold on" and you haven't answered: it waits for you, but not forever (holdExpiresHours). */
function isWaitingOnYou(chatId) {
  const at = waitingOnYou.get(chatId);
  if (!at) return false;
  if (at === Infinity) return true;
  if (Date.now() - at > (config.holdExpiresHours ?? 2) * 3_600_000) {
    waitingOnYou.delete(chatId);
    return false;
  }
  return true;
}

/** When you last texted this chat yourself (kept across restarts). */
function youLastTexted(chatId) {
  const t = youRepliedAt.get(chatId) || (handled[`mine:${chatId}`] ? new Date(handled[`mine:${chatId}`]) : null);
  return t || undefined;
}

/** One answer (however many message bubbles) counts once towards the hourly limit. */
function countReply(chatId) {
  const log = (replyLog.get(chatId) ?? []).filter((t) => Date.now() - t < 3_600_000);
  log.push(Date.now());
  replyLog.set(chatId, log);
}

/** Post an alert in homebase that you can answer by replying (swipe-reply) to it. */
async function alert(chatId, name, body, picture, extra = {}) {
  const n = alertNo++;
  const footer = extra.draft
    ? extra.draft.length
      ? `_#${n} · Swipe-reply ✅ to send it, or reply with your own words to send those. Or just tell me what to do ("skip it", "make it shorter")._`
      : `_#${n} · Swipe-reply with what to send ${name}, or tell me ("skip it")._`
    : `_#${n} · Swipe-reply to answer ${name}, or tell me what to do ("I've dealt with it, carry on")._`;
  const text = `${body}\n\n${footer}`;
  let sent;
  if (picture && (homebaseId || myId)) {
    sent = await client.sendMessage(homebaseId || myId, picture, { caption: `${BOT_TAG} ${text}` }).catch((err) => {
      console.error('Could not send chat picture:', err.message);
      return null;
    });
  }
  sent ??= await tellMe(text);
  const target = { chatId, name, n, at: new Date().toISOString(), body, ...extra };
  if (sent?.id?._serialized) target.msgId = sent.id._serialized;
  if (!extra.draft) activity.log('alert', body.split('\n')[0].replace(/\*/g, ''), { chatId, n });
  alertsByNo.set(n, target);
  if (target.msgId) alerts.set(target.msgId, target);
  saveAlerts();
  return n;
}

/** Business number, approval mode: post a drafted reply to Qp Homebase and send nothing until you approve it. */
const awaitingApproval = new Set(); // chats with a draft waiting for you (so the planner gets one to-do, not many)
async function askApproval(chatId, person, result, recent, latest, note = '', extra = {}) {
  const draft = result?.action === 'reply' ? humanise(result.messages.map((m) => m.trim()).filter(Boolean)) : [];
  const open = [...alertsByNo.values()].find((t) => t.chatId === chatId && t.draft && !t.handled);
  if (open && open.latest === clip(latest, 600)) return; // the same message is already waiting for you
  // A newer message replaces any older draft for this chat, so a stale reply can't be sent.
  for (const t of alertsByNo.values()) if (t.chatId === chatId && t.draft && !t.handled) Object.assign(t, { handled: true, superseded: true });
  saveAlerts();
  const why = result?.action === 'hold' ? `\n_(${result.reason || 'needs you'})_` : result?.action === 'notify' ? `\n_(${result.topic}: ${result.about})_` : note ? `\n_(${note})_` : '';
  const picture = await chatPicture(person, recent, 'Waiting for your approval');
  await alert(
    chatId,
    person.name,
    `${extra.call ? `📞 *${person.name} wants a call*${extra.call.date ? `: ${callLabel(extra.call)}` : ' (no time yet)'}` : `✋ *Approve reply to ${person.name}*`}\n\n"${clip(latest, 300)}"\n\n${draft.length ? `*Draft:*\n${draft.join('\n')}` : '*No draft* — this one needs you.'}${why}${extra.call?.date && extra.call?.time ? `\n\n_Approve (✅) to send this and add the call to your Qp Homebase CRM (shows on My day)._` : ''}`,
    picture,
    { draft, latest: clip(latest, 600), ...extra },
  );
  activity.log('draft', `✋ Draft for ${person.name} is waiting for your approval`, { chatId });
  if (!awaitingApproval.has(chatId)) {
    awaitingApproval.add(chatId);
    await homebase.addTodo(`Approve reply to ${person.name} (WhatsApp)`);
  }
}

/** "Sat 30 Nov, 14:00" */
const callLabel = (c) =>
  c.date
    ? `${new Date(`${c.date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}${c.time ? `, ${c.time}` : ''}${c.when ? ` (“${c.when}”)` : ''}`
    : c.when || 'time to agree';

/** Add an approved call to the Qp Homebase CRM as a follow-up on that day. */
async function bookCall(target, call) {
  const L = leads[target.chatId];
  addEvent({ kind: 'call', title: `Call with ${target.name}`, date: call.date, time: call.time, minutes: call.minutes || 30, place: 'phone', who: target.name, chatId: target.chatId, source: 'booked' });
  const number = L?.number || network.get(target.chatId)?.number || target.chatId.replace(/@.*/, '');
  const id = await homebase.addCall({ contactId: L?.contactId, name: target.name, phone: number, date: call.date, start: call.time, minutes: call.minutes || 30, notes: L ? criteriaText(L.details) : '' });
  if (id) {
    if (L) {
      L.contactId = id;
      L.callOn = call.date;
      saveJson(paths.leads, leads);
    }
    activity.log('client', `📅 Call with ${target.name} booked: ${callLabel(call)} (follow-up in the Qp Homebase CRM)`, { chatId: target.chatId });
    await tellMe(`📅 Call with *${target.name}* booked for ${callLabel(call)}. It's a follow-up in your Qp Homebase CRM, so it shows on My day.`);
  } else {
    await tellMe(`📅 Call with *${target.name}* is ${callLabel(call)}. I couldn't add it to the Qp Homebase CRM (is it running?), so put it in your calendar yourself.`);
  }
}

const APPROVE = /^(✅|👍|ok(ay)?|yes|y|send( it)?|approve(d)?|go)\W*$/i;

/** A WhatsApp-style picture of the recent conversation, or null if pictures are off or it fails. */
async function chatPicture(person, recent, subtitle) {
  if (config.chatPictures === false || !client.pupBrowser) return null;
  try {
    const messages = recent
      .slice(-(config.chatPictureMessages ?? 15))
      .map((m) => ({ fromMe: m.fromMe, text: describe(m), time: new Date(m.timestamp * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) }))
      .filter((m) => !m.text.startsWith(BOT_TAG));
    const png = await renderChatPng(client.pupBrowser, { title: person.name, subtitle, messages });
    return new MessageMedia('image/png', png, `chat-${Date.now()}.png`);
  } catch (err) {
    console.error('Could not draw chat picture:', err.message);
    return null;
  }
}

/** Remind you again later if you still haven't answered someone the bot flagged. */
function remindLater(chatId, name, about) {
  const hours = config.remindAfterHours ?? 3;
  if (!hours) return;
  clearTimeout(reminders.get(chatId));
  reminders.set(
    chatId,
    setTimeout(async () => {
      reminders.delete(chatId);
      if (!isWaitingOnYou(chatId)) return;
      await alert(chatId, name, `⏰ Reminder: you still need to respond to *${name}*${about ? ` about ${about}` : ''}.`);
      remindLater(chatId, name, about);
    }, hours * 3_600_000),
  );
}

/** Post (or update) a deal sourcing task in homebase when an investor tells us what they want. */
async function trackLead(chatId, person, lead, recent = []) {
  // Someone offering US property (agent, sourcer, landlord, SA operator) isn't a client: never search for them.
  const existing = leads[chatId];
  if (lead?.offeringToUs && existing && !existing.supplier && !(existing.packs || []).length && !existing.manual) {
    Object.assign(existing, { supplier: true, stage: existing.stage === 'searching' ? 'new' : existing.stage });
    cancelledSearches.add(chatId);
    saveJson(paths.leads, leads);
    activity.log('client', `${existing.name} is offering properties to you (not looking for deals), so no deal search runs for them`, { chatId });
  }
  if (!config.leadTasks?.enabled || !lead?.isLead || lead.offeringToUs) return;
  const details = Object.fromEntries(LEAD_FIELDS.map((f) => [f, (lead[f] || '').trim()]).filter(([, v]) => v));
  if (!Object.keys(details).length) return;
  const before = JSON.stringify(leads[chatId]?.details ?? {});
  if (before === JSON.stringify(details)) return; // nothing new
  const isNew = !leads[chatId];
  delete handled[`removed:${chatId}`];
  // New strategy (from strategy.buyOnlySince): source properties to BUY; brand-new clients who want to RENT are
  // helped onto Deal Pro instead. Anyone who messaged before it started keeps the old way.
  const since = Date.parse(config.strategy?.buyOnlySince || '') || Infinity;
  const firstAt = (recent[0]?.timestamp || 0) * 1000;
  const brandNew = isNew && firstAt > since && !hadHistory(chatId);
  leads[chatId] = { stage: 'new', packs: [], ...(isNew ? { createdAt: new Date().toISOString(), newStrategy: brandNew && buyOnly() } : {}), ...leads[chatId], channel: channelOf(chatId), name: person.name, number: person.number, details, updatedAt: new Date().toISOString() };
  saveJson(paths.leads, leads);
  const L = leads[chatId];
  if (L.dealProReferral && !wantsToRent(details)) {
    // They turned out to be buying after all (e.g. a lease option with the option to buy): source it for them.
    delete L.dealProReferral;
    saveJson(paths.leads, leads);
    activity.log('client', `${person.name} is buying after all (${short(details)}): sourcing deals for them, not pointing them to Deal Pro`, { chatId });
  }
  if (L.newStrategy && wantsToRent(details) && !L.dealProReferral) {
    L.dealProReferral = new Date().toISOString();
    saveJson(paths.leads, leads);
    activity.log('client', `${person.name} wants to rent (${short(details)}): pointing them to Deal Pro instead of sourcing it`, { chatId });
    await trackProspect(chatId, person, 'curious').catch(() => {});
  }
  await syncHomebase(chatId);
  await homebase.logActivity(leads[chatId].contactId, `${isNew ? 'New investor from WhatsApp' : 'Updated criteria'}:\n${criteriaText(details)}`);
  activity.log('client', `${isNew ? 'New client' : 'Client updated'}: ${person.name} — ${short(details) || 'criteria so far: ' + Object.values(details).join(', ')}`, { chatId });
  const labels = { lookingFor: 'Looking for', strategy: 'Strategy', areas: 'Areas', budget: 'Budget', timeline: 'Timeline', finance: 'Finance', notes: 'Notes' };
  const lines = Object.entries(details).map(([k, v]) => `• *${labels[k]}:* ${v}`).join('\n');
  const plan = config.leadTasks.plan ? `\n*Plan:* ${config.leadTasks.plan}` : '';
  await tellMe(`📋 *${isNew ? 'New deal sourcing task' : 'Deal sourcing task updated'}* — ${person.name}${person.number ? ` (+${String(person.number).replace(/\D/g, '')})` : ''}${plan}\n${lines}\n\n_Task: find deals that match and send them over._`);
}

// ---------- deal broker: criteria → Claude search → deal pack → feedback → … ----------
const short = (d) => [d.strategy, d.areas, d.budget].filter(Boolean).join(' · ');

/** For a brand-new chat under the buy-only strategy: what to do if they turn out to want to rent. */
function newClientRule(chatId, recent) {
  if (!buyOnly() || leads[chatId]) return '';
  const since = Date.parse(config.strategy.buyOnlySince) || Infinity;
  if (!((recent[0]?.timestamp || 0) * 1000 > since) || hadHistory(chatId)) return '';
  return `\n\nHOW WE WORK NOW: we source property for clients to BUY (buy-to-let, HMO, BRRR, flips, commercial, auction, below market value). If this person wants to RENT (a home or rooms, rent-to-rent, R2HMO, R2SA, company lets, serviced accommodation, social/supported housing leases), we don't source rentals: don't promise to find or send them rentals. Recommend Deal Pro (usedealpro.com) instead, in a helpful way: it searches the rental sites in one go, finds landlords letting direct or open to a company let, and runs the rent-to-rent / HMO / SA numbers, and it's free to start. If they want to buy, source it as normal.`;
}

/** The buy-only strategy is on for clients who first message after it started. */
const buyOnly = () => config.strategy?.buyOnly !== false && !!config.strategy?.buyOnlySince;
/** Did this chat exist before the new strategy started (any reply, draft, contact or learned messages)? */
function hadHistory(chatId) {
  return Boolean(prospects[chatId] || network.get(chatId) || style.chats?.[chatId] || handled[`sent:${chatId}`]);
}

/** Keep the Qp Homebase planner (plan step + CRM contact) in step with where this investor is. */
async function syncHomebase(chatId) {
  const L = leads[chatId];
  if (!L || !homebase.enabled) return;
  const last = L.packs?.at(-1);
  const text = {
    new: `📋 ${L.name} — ${short(L.details) || 'getting their criteria'}`,
    searching: `🔎 Searching deals for ${L.name} — ${short(L.details)}`,
    sent: `📦 Deal pack sent to ${L.name} (${last?.deals.length ?? 0} deals, ${last ? new Date(last.at).toLocaleDateString('en-GB') : ''}) — waiting for feedback`,
    nodeals: `⚠️ No live deals found yet for ${L.name} — ${short(L.details)}`,
    ready: `🎯 ${L.name} wants to proceed: ${L.proceedWith || 'a deal from the pack'} — call them`,
    agreement: `✍️ ${L.name}: subject to agreement — ${L.contract?.about || 'contract to put in place'}`,
  }[L.stage || 'new'];
  const notes = `${criteriaText(L.details)}

Deal packs sent: ${L.packs?.length ?? 0}${(L.packs ?? []).map((p, i) => `
#${i + 1} ${new Date(p.at).toLocaleDateString('en-GB')}: ${p.deals.map((d) => `${d.title}, ${d.area}, ${d.price}`).join(' | ')}`).join('')}`;
  const stepId = await homebase.upsertStep(L, text);
  const contactId = await homebase.upsertContact(L, { name: L.name, phone: L.number, notes, stage: L.stage });
  if (stepId) L.stepId = stepId;
  if (contactId) L.contactId = contactId;
  saveJson(paths.leads, leads);
}

/** What the reply AI should know about this investor's deals so far. */
function networkContext(chatId) {
  const lines = [];
  for (const m of network.offersTo(chatId)) {
    const seeker = network.get(m.seekerId);
    if (seeker) lines.push(`On ${new Date(m.offeredAt || m.at).toLocaleDateString('en-GB')} you told them about an investment opportunity (without saying whose): ${needText(seeker)}. If they want to hear more or be introduced, say you'll put them in touch and set introInterest "yes"; if they turn it down, set "no". Never share the other person's name or number yourself.`);
  }
  const me = network.get(chatId);
  if (network.isSeeker(me)) lines.push(`They need investment (${needText(me)}). You are checking your own network of investors for them: say so if relevant, but never promise anything or name anyone.`);
  return lines.join('\n');
}

function dealContext(chatId) {
  const L = leads[chatId];
  const net = networkContext(chatId);
  if (!L || !config.broker?.enabled) return net;
  const lines = net ? [net] : [];
  if (L.stageNote?.why) lines.push(`${config.ownerName} moved this client to "${STAGE_NAMES[L.stageNote.to] || L.stageNote.to}" on ${new Date(L.stageNote.at).toLocaleDateString('en-GB')}. Why, from the chat: ${L.stageNote.why}${L.stageNote.next ? ` Next step: ${L.stageNote.next}.` : ''}`);
  if (L.dealProReferral) lines.push(`THIS CLIENT WANTS TO RENT, AND WE NO LONGER SOURCE RENTALS (we source properties to BUY). Don't promise to find or send them rentals and don't run a search. Instead, in a friendly, helpful way, recommend Deal Pro (usedealpro.com): its Deal Finder searches the rental sites (OpenRent, SpareRoom, Rightmove, Zoopla, Gumtree, Facebook Marketplace) in one go, off-market mode finds landlords letting direct or open to a company let, and the Deal Analyser runs the rent-to-rent / HMO / SA numbers. It's free to start. Relate it to exactly what they want, answer their questions about it, and offer help getting started. If they would also consider BUYING, say you can source purchase deals for them.`);
  if (L.stage === 'searching') lines.push('You are searching for deals that match what they asked for. Tell them they are on the way if they ask; never make up deals.');
  if (L.stage === 'nodeals') lines.push('Your last search found nothing suitable yet. You are still looking.');
  // Photos the bot sent them, and which property each is of (so "which one is this for?" can be answered).
  const sentPics = (sentIds[chatId] || []).filter((x) => x.kind === 'photo' || x.kind === 'file');
  if (sentPics.length) {
    const info = packDealInfo(chatId);
    const byTime = new Map();
    for (const x of sentPics) {
      const k = new Date(x.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      byTime.set(k, [...(byTime.get(k) || []), x.deal ? `Deal ${x.deal} (${info[x.deal - 1]?.title || ''}, ${info[x.deal - 1]?.area || ''})` : 'a photo/file']);
    }
    lines.push(`PHOTOS AND FILES YOU SENT THEM (in order):\n${[...byTime].map(([t, l]) => `  ${t}: ${l.map((d, i) => `#${i + 1} ${d}`).join('; ')}`).join('\n')}`);
  }
  (L.packs ?? []).forEach((p, i) =>
    lines.push(`Deal pack #${i + 1} sent ${new Date(p.at).toLocaleDateString('en-GB')}:\n${p.deals.map((d, j) => `  ${j + 1}. ${d.title}, ${d.area}, ${d.price} (${d.strategy})`).join('\n')}`),
  );
  if (L.stage === 'ready') lines.push(`They want to go ahead (${L.proceedWith}). ${config.ownerName} has been told and will be in touch about next steps (agreement, fee, viewings arranged by them, due diligence). Keep looking after them: answer questions, confirm you've passed it on and that ${config.ownerName} will be in touch shortly, remind them to do their own due diligence. Don't agree prices, fees or terms yourself.`);
  lines.push(`A deal search starts by itself the moment their strategy, areas and budget are all known (it runs on ${engineName()}); then say the deals are being pulled together. Never say you're searching when one of those is still missing: ask for it.`);
  if (!isReady(L.details, config)) lines.push(`Before you can search you still need: ${(config.broker.requiredFields ?? ['strategy', 'areas', 'budget']).filter((f) => !L.details[f]).join(', ')}.`);
  return lines.join('\n');
}

const STAGE_NAMES = { new: 'Getting criteria', searching: 'Searching', sent: 'Pack sent', nodeals: 'No deals yet', ready: 'Wants to proceed', agreement: 'Subject to agreement' };
/**
 * You moved a client to another stage (dashboard or chat). The client moves straight away; then the bot reads
 * the whole chat to see why, fills in anything missing from what they want, and starts a deal search when they
 * still need deals (none sent yet, asked for more, or you moved them to Searching). You're told what it found.
 */
async function changeStage(chatId, stage, by = 'the dashboard') {
  const L = leads[chatId];
  if (!L) throw new Error('That client isn\'t in the pipeline.');
  if (!STAGE_NAMES[stage]) throw new Error(`There's no stage called "${stage}".`);
  if (L.stage === 'searching' && stage !== 'searching') throw new Error(`${L.name}'s search is still running: stop it on their card first.`);
  if (stage === 'sent' && !(L.packs || []).length) throw new Error(`${L.name} has no deal pack on record, so they can't be "Pack sent". Move them to Searching to find deals.`);
  const from = L.stage || 'new';
  if (stage !== 'searching') {
    L.stage = stage;
    if (stage === 'sent') L.searchedKey = criteriaKey(L.details);
    L.updatedAt = new Date().toISOString();
    saveJson(paths.leads, leads);
    await within(15_000, syncHomebase(chatId));
  }
  activity.log('client', `${L.name} moved from "${STAGE_NAMES[from] || from}" to "${STAGE_NAMES[stage]}" by you (${by}): reading the chat to see why`, { chatId });
  L.reviewing = { to: stage, at: new Date().toISOString() };
  reviewAfterMove(chatId, from, stage)
    .catch((err) => activity.log('error', `Couldn't review ${L.name}'s chat after the move: ${err.message}`, { chatId }))
    .finally(() => { delete L.reviewing; saveJson(paths.leads, leads); });
  return stage === 'searching' ? `moving ${L.name} to Searching: reading their chat first, then the search starts` : `moved ${L.name} to "${STAGE_NAMES[stage]}" (reading their chat to see what's needed next)`;
}

async function reviewAfterMove(chatId, from, to) {
  const L = leads[chatId];
  const history = await channelHistory(chatId, 60);
  let r = null;
  if (history.length) r = await reviewStage({ config, contactName: L.name, history, from: STAGE_NAMES[from] || from, to: STAGE_NAMES[to], details: L.details || {}, packs: L.packs || [] }).catch(() => null);
  // Fill in what they want from the whole chat, without overwriting anything already on record.
  const added = [];
  for (const [k, v] of Object.entries(r?.criteria || {})) {
    if (String(v || '').trim() && !String(L.details?.[k] || '').trim()) {
      L.details = { ...(L.details || {}), [k]: String(v).trim() };
      added.push(k);
    }
  }
  if (added.length && L.dealProReferral && !wantsToRent(L.details)) delete L.dealProReferral;
  L.stageNote = { why: r?.why || '', next: r?.nextStep || '', from, to, at: new Date().toISOString() };
  saveJson(paths.leads, leads);
  const hasPack = (L.packs || []).length > 0;
  const wantSearch = to === 'searching' || r?.needsSearch || (!hasPack && !r?.hasDeal && ['new', 'nodeals', 'ready', 'agreement'].includes(to));
  const missing = (config.broker?.requiredFields ?? ['strategy', 'areas', 'budget']).filter((f) => !String(L.details?.[f] || '').trim());
  let outcome;
  if (!wantSearch) outcome = 'No search needed.';
  else if (!config.broker?.enabled) outcome = 'Deal search is turned off in the settings.';
  else if (missing.length) {
    // Keep the status you picked: just say what's missing so the search can start.
    outcome = `They still need deals, but I can't search yet: I don't know their ${missing.join(', ')}. The bot will ask, or add it on their card, then press Run search.`;
  } else if (L.stage === 'searching' || queuedSearches.has(chatId)) outcome = 'A search is already running for them.';
  else if (waStatus !== 'ready' && channelOf(chatId) !== 'linkedin') outcome = "They need deals, but WhatsApp isn't connected, so the pack couldn't be sent: press Run search on their card once it's connected.";
  else {
    queueSearch(chatId, { force: true });
    outcome = `Searching for deals now (${engineName()}).`;
  }
  const note = `🔀 *${L.name}* → ${STAGE_NAMES[to]}${r?.why ? `\n*Why (from the chat):* ${r.why}` : ''}${r?.nextStep ? `\n*Next:* ${r.nextStep}` : ''}${added.length ? `\n*Filled in from the chat:* ${added.map((k) => `${k}: ${L.details[k]}`).join(' · ')}` : ''}\n${outcome}`;
  activity.log('client', note.replace(/\*/g, ''), { chatId });
  await tellMe(note).catch(() => {});
  await within(15_000, syncHomebase(chatId));
}

/** After replying: start a search when the criteria are complete (or changed), or hand over when they want to proceed. */
async function brokerStep(chat, person, result, recent) {
  const chatId = chat.id._serialized;
  const L = leads[chatId];
  if (!config.broker?.enabled || !L) return;
  if (L.dealProReferral && !wantsToRent(L.details || {})) {
    delete L.dealProReferral; // they're buying after all (e.g. a lease option): source it
    saveJson(paths.leads, leads);
  }

  if (result?.dealIntent === 'proceed' && L.stage !== 'ready' && L.stage !== 'agreement') {
    L.stage = 'ready';
    L.proceedWith = result.proceedWith || 'a deal from the pack';
    saveJson(paths.leads, leads);
    // You get an alert to take it forward; the bot keeps looking after the chat meanwhile
    // (answering questions, keeping them warm) without agreeing anything on your behalf.
    await syncHomebase(chatId);
    await homebase.addTodo(`Call ${L.name} — wants to proceed with ${L.proceedWith}`);
    await homebase.logActivity(L.contactId, `🎯 Wants to move forward with ${L.proceedWith}`);
    activity.log('client', `🎯 ${L.name} wants to move forward with ${L.proceedWith}`, { chatId });
    const picture = await chatPicture(person, recent, 'Ready to move forward');
    const hasFull = (L.packs ?? []).some((p) => p.files?.full);
    await alert(chatId, person.name, `🎯 *${person.name} wants to move forward* with ${L.proceedWith}.${hasFull ? `\n\nThe full details (address, listing, evidence) are ready: once they've signed the NDA, tell me "send ${person.name} the full details", or use Send full details on their card on the dashboard.` : ''}

The bot keeps the conversation going (without agreeing terms) until you step in.`, picture);
    remindLater(chatId, person.name, `moving forward with ${L.proceedWith}`);
    return;
  }

  // When a search starts (exactly): as soon as their strategy, areas and budget are all known, it starts by itself.
  // Anything that stops it is logged, and you're told when it's a judgement call (renter or supplier), so you can override it.
  const missing = (config.broker.requiredFields ?? ['strategy', 'areas', 'budget']).filter((f) => !String(L.details?.[f] || '').trim());
  const blocked = L.supplier ? 'they supply deals rather than buy them' : L.dealProReferral ? 'they look like they want to RENT, so they were pointed to Deal Pro' : missing.length ? `still need their ${missing.join(', ')}` : '';
  if (blocked && !['searching', 'ready', 'agreement'].includes(L.stage)) {
    const key = `sblock:${chatId}`;
    const why = `${blocked}|${criteriaKey(L.details)}`;
    if (handled[key] !== why) {
      handled[key] = why;
      saveJson(paths.handled, handled);
      activity.log('search', `Not searching for ${L.name} yet: ${blocked}`, { chatId });
      if (!missing.length) await tellMe(`🔎 *No deal search for ${L.name}*: ${blocked}.
${criteriaText(L.details)}

_If that's wrong, press Run search on their card (or tell me "search for ${L.name}")._`).catch(() => {});
    }
    return;
  }
  if (['searching', 'ready', 'agreement'].includes(L.stage)) return;
  // Searches are expensive (your Claude subscription), so they run only when what the client wants
  // has really changed, or they ask for more/different deals, and at most twice a day per client
  // (Run search on the dashboard always works).
  const changed = criteriaKey(L.details) !== L.searchedKey;
  if (!changed && result?.dealIntent !== 'more') return;
  const today = (L.searchLog || []).filter((t) => Date.now() - t < 24 * 3_600_000);
  // A cap on all automatic searches in a day (Claude subscription), whatever the number of clients.
  const allToday = Object.values(leads).flatMap((x) => x.searchLog || []).filter((t) => Date.now() - t < 24 * 3_600_000).length;
  if (allToday >= (config.broker?.maxSearchesPerDay ?? 6)) {
    if (handled.__searchCapNote !== new Date().toDateString()) {
      handled.__searchCapNote = new Date().toDateString();
      saveJson(paths.handled, handled);
      await tellMe(`🔎 ${allToday} deal searches today already, so I'm not starting more automatically (to save your Claude allowance). ${L.name} is waiting: use Run search on the dashboard if you want it now.`).catch(() => {});
    }
    activity.log('search', `${L.name}: daily search limit reached (${allToday} today); use Run search to force one`, { chatId });
    return;
  }
  if (today.length >= (config.broker?.maxSearchesPerClientPerDay ?? 2)) {
    activity.log('search', `${L.name}: not searching again yet (already ${today.length} searches today); use Run search to force one`, { chatId });
    return;
  }
  if (!changed && today.length && Date.now() - Math.max(...today) < 6 * 3_600_000) return; // asked for "more" again within 6 hours
  queueSearch(chatId);
}

/** "…limit · resets 1:30am (Europe/London)" → the next time that is (plus a couple of minutes). */
function limitResetTime(message) {
  if (!/limit/i.test(message)) return null;
  const m = String(message).match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  const d = new Date();
  if (!m) {
    d.setHours(d.getHours() + 5); // no time given: try again in five hours
    return d;
  }
  let h = Number(m[1]) % 12;
  if (!m[3] && Number(m[1]) >= 12) h = Number(m[1]);
  if (/pm/i.test(m[3] || '')) h += 12;
  d.setHours(h, Number(m[2] || 0) + 3, 0, 0);
  if (d <= new Date()) d.setDate(d.getDate() + 1);
  return d;
}
const retryTimers = new Map();
function scheduleSearchRetry(chatId) {
  const L = leads[chatId];
  if (!L?.retryAt) return;
  clearTimeout(retryTimers.get(chatId));
  retryTimers.set(
    chatId,
    setTimeout(() => {
      retryTimers.delete(chatId);
      const lead = leads[chatId];
      if (!lead?.retryAt || lead.stage === 'searching') return;
      delete lead.retryAt;
      if (isReady(lead.details || {}, config)) {
        activity.log('search', `Claude limit has reset: running ${lead.name}'s search again`, { chatId });
        queueSearch(chatId);
      }
    }, Math.max(Date.parse(L.retryAt) - Date.now(), 5_000)),
  );
}

const queuedSearches = new Set(); // in order: the first one is running (or about to)
const cancelledSearches = new Set();
function queueSearch(chatId, { force = false } = {}) {
  const L = leads[chatId];
  if (queuedSearches.has(chatId)) return; // already waiting for its turn: never search twice
  cancelledSearches.delete(chatId);
  if (force) delete L.supplier;
  queuedSearches.add(chatId);
  delete L.retryAt;
  L.searchLog = [...(L.searchLog || []).filter((t) => Date.now() - t < 7 * 86_400_000), Date.now()];
  L.stage = 'searching';
  L.searchedKey = criteriaKey(L.details);
  saveJson(paths.leads, leads);
  searchChain = searchChain
    .then(async () => {
      const lead = leads[chatId];
      if (!lead || cancelledSearches.delete(chatId) || lead.stage !== 'searching') return; // cancelled while it waited
      // A search can never hold up the ones behind it: if anything in it hangs (WhatsApp, the planner,
      // Claude), it is stopped after the search time limit plus 10 minutes and the next one starts.
      const limitMs = ((config.broker?.searchTimeoutMinutes ?? 20) + 10) * 60_000;
      const outcome = await within(limitMs, runSearch(chatId).then(() => 'ok', (err) => (console.error('Deal search error:', err), 'error')), 'stuck');
      if (outcome !== 'stuck') return;
      const run = searchRuns.filter((r) => r.chatId === chatId).at(-1);
      if (run?.status === 'running') {
        searchProcs.get(run.id)?.kill('SIGTERM');
        Object.assign(run, { status: 'failed', error: 'Took too long and was stopped so other searches could run', finishedAt: new Date().toISOString() });
        saveJson(paths.searches, searchRuns);
      }
      if (lead.stage === 'searching') {
        const done = run?.status === 'done';
        Object.assign(lead, done ? { stage: restStage(lead), searchedKey: criteriaKey(lead.details) } : { stage: restStage(lead), searchedKey: null });
        saveJson(paths.leads, leads);
      }
      activity.log('error', `${lead.name}'s deal search got stuck and was stopped, so the next search could start. Use Run search to try again.`, { chatId });
    })
    .catch((err) => console.error('Deal search error:', err))
    .finally(() => queuedSearches.delete(chatId));
}

/** Every 5 minutes: a client shown as "searching" that isn't in the queue gets queued again (once) or reset. */
setInterval(() => {
  if (waStatus !== 'ready') return;
  for (const [chatId, L] of Object.entries(leads)) {
    if (L.stage !== 'searching' || queuedSearches.has(chatId)) continue;
    L.searchRestarts = (L.searchRestarts || 0) + 1;
    if (L.searchRestarts <= 1 && !L.supplier) queueSearch(chatId);
    else {
      Object.assign(L, { stage: restStage(L), searchedKey: null, searchRestarts: 0 });
      saveJson(paths.leads, leads);
      activity.log('search', `${L.name}'s search wasn't running, so it was reset. Use Run search to start it.`, { chatId });
    }
  }
}, 5 * 60_000).unref();

async function runSearch(chatId) {
  const L = leads[chatId];
  // A retry from the dashboard can pick the engine for this one search; otherwise the "Search with" setting.
  const engine = ['claude', 'dealpro'].includes(L.nextEngine) ? L.nextEngine : searchEngine();
  delete L.nextEngine;
  const engineLabel = engine === 'dealpro' ? 'Deal Pro' : 'Claude';
  await within(15_000, syncHomebase(chatId));
  await within(15_000, tellMe(`🔎 Searching for deals for *${L.name}* (${engineLabel})…
${criteriaText(L.details)}`));
  console.log(`Searching deals for ${L.name}: ${short(L.details)}`);
  const run = { id: Date.now(), chatId, name: L.name, criteria: { ...L.details }, engine, model: engine === 'dealpro' ? `Deal Pro ${config.dealPro?.level || 'standard'}` : config.broker?.model || 'default', startedAt: new Date().toISOString(), status: 'running' };
  searchRuns.push(run);
  if (searchRuns.length > 100) searchRuns.splice(0, searchRuns.length - 100);
  saveJson(paths.searches, searchRuns);
  activity.log('search', `🔎 ${engineLabel} is searching deals for ${L.name} (${short(L.details)})`, { chatId });
  const finishRun = (status, extra = {}) => {
    Object.assign(run, { status, finishedAt: new Date().toISOString(), seconds: Math.round((Date.now() - Date.parse(run.startedAt)) / 1000), ...extra });
    L.searchRestarts = 0;
    saveJson(paths.searches, searchRuns);
  };
  let res;
  try {
    const exclude = (L.packs ?? []).flatMap((p) => p.deals.map((d) => d.url)).filter(Boolean);
    run.steps = [];
    let saveSoon = null;
    res = await (engine === 'dealpro' ? dealPro.searchDeals : searchDeals)(config, L.details, {
      exclude,
      onStart: (child) => {
        searchProcs.set(run.id, child);
        run.pid = child.pid;
      },
      // Every step Claude takes (each web search, each page it opens) is kept for the dashboard.
      onStep: (step) => {
        if (step.kind === 'ok' && run.steps.length && run.steps.at(-1).kind !== 'ok') run.steps.at(-1).done = true;
        else if (step.kind === 'fail' && run.steps.length) Object.assign(run.steps.at(-1), { failed: true, why: step.text });
        else run.steps.push(step);
        if (run.steps.length > 300) run.steps.splice(0, run.steps.length - 300);
        run.lastStepAt = step.at;
        clearTimeout(saveSoon);
        saveSoon = setTimeout(() => saveJson(paths.searches, searchRuns), 3000);
      },
    }).finally(() => {
      clearTimeout(saveSoon);
      searchProcs.delete(run.id);
    });
  } catch (err) {
    finishRun('failed', { error: err.message });
    activity.log('error', `Deal search for ${L.name} failed: ${err.message}`, { chatId });
    L.stage = restStage(L);
    L.searchedKey = null; // try again on their next message
    // Your Claude usage limit: run it again by itself once the limit resets (not only when they next message).
    const resetAt = limitResetTime(err.message);
    if (resetAt) {
      L.retryAt = resetAt.toISOString();
      scheduleSearchRetry(chatId);
    }
    saveJson(paths.leads, leads);
    await syncHomebase(chatId);
    await tellMe(`⚠️ The deal search for *${L.name}* didn't work: ${err.message}${resetAt ? `\n\n_It runs again by itself at ${resetAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}, when your Claude limit resets._` : ''}`);
    return;
  }

  if (!res.deals.length) {
    finishRun('nodeals', { summary: res.summary, deals: [] });
    activity.log('search', `No live deals found for ${L.name}: ${clip(res.summary, 200)}`, { chatId });
    L.stage = 'nodeals';
    saveJson(paths.leads, leads);
    await syncHomebase(chatId);
    await homebase.addTodo(`Find deals for ${L.name} (${short(L.details)}) — the search found none`);
    await homebase.logActivity(L.contactId, `Claude search found no live deals yet: ${clip(res.summary, 500)}`, 'note');
    await tellMe(`⚠️ No live deals found for *${L.name}* yet.
${res.summary}

_They haven't been told. The bot searches again if they change what they want or ask for more._`);
    return;
  }

  const chat = await getChat(chatId);
  // Photos from the listings go inside the pack itself, so it has no links back to the listing.
  const deals = await embedPhotos(res.deals);
  // No agent logos or watermarks in what the client sees: blur them, or leave the photo out if it can't be checked.
  for (const d of deals) {
    const kept = [];
    for (const p of d.photoData || []) {
      const c = await photoCleaner.clean(p).catch(() => null);
      if (c) kept.push(c);
    }
    if (kept.length < (d.photoData || []).length) activity.log('error', `Left out ${(d.photoData || []).length - kept.length} photo(s) of ${d.title} that couldn't be checked for agent logos`, { chatId });
    d.photoData = kept;
  }
  const packData = { clientName: L.name, ownerName: config.ownerName, brand: config.broker?.brand || 'Deal Pro', details: L.details, summary: res.summary, deals };
  // The client gets one HTML file (pre-NDA, photos included) that opens on their phone; you get a PDF with the listing links.
  // Official WhatsApp can't send HTML files, so clients get the pre-NDA pack as a PDF there.
  const asHtml = !cloudMode && (config.broker?.packFormat || 'html') === 'html';
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const safe = L.name.replace(/[^\w-]+/g, '_').slice(0, 40) || 'client';
  // client = pre-NDA pack they get now · owner = your PDF with links · full = the full details (address,
  // listing, evidence) kept ready for when they sign the NDA and want to proceed.
  const files = { client: `${paths.profile}-${safe}-${stamp}-client.${asHtml ? 'html' : 'pdf'}`, owner: `${paths.profile}-${safe}-${stamp}-yours.pdf`, full: `${paths.profile}-${safe}-${stamp}-full.html` };
  const clientData = asHtml
    ? Buffer.from(packHtml({ ...packData, includeLinks: false }), 'utf8')
    : Buffer.from(await renderPackPdf(client.pupBrowser, { ...packData, includeLinks: !!config.broker?.includeLinksForClient }), 'base64');
  const ownerPdf = await renderPackPdf(client.pupBrowser, { ...packData, includeLinks: true });
  fs.writeFileSync(path.join(paths.packsDir, files.client), clientData);
  fs.writeFileSync(path.join(paths.packsDir, files.full), packHtml({ ...packData, includeLinks: true }), 'utf8');
  fs.writeFileSync(path.join(paths.packsDir, files.owner), Buffer.from(ownerPdf, 'base64'));
  finishRun('done', { summary: res.summary, deals: res.deals.map((d) => ({ title: d.title, area: d.area, price: d.price, url: d.listingUrl })), files });

  const recent = await chat.fetchMessages({ limit: 20 });
  const history = recent.map((m) => ({ fromMe: m.fromMe, text: describe(m) }));
  const first = !(L.packs ?? []).length;
  const rental = isRental(L.details);
  const what = rental ? `${res.deals.length} rental options with photos (a file that opens in their browser)` : `a deal pack with ${res.deals.length} deals and photos (a file that opens in their browser)`;
  let note =
    (await writeAsOwner({
      config,
      styleGuide: style.guide,
      contactName: L.name,
      history,
      instruction: `You're sending them ${what} that match what they asked for (${short(L.details)}). Say so briefly and ask them to have a look and tell you which ones they like${first ? '' : ', since these are new ones'}. Don't list the deals. Also say in a few words that each one still has to be confirmed for their strategy (${L.details?.strategy || 'their plans'}) with the agent/landlord before they commit, and that you'll do that for the ones they like.`,
    }).catch(() => null)) || `Found ${res.deals.length} deals that match what you're after, have a look and let me know which ones you like 👇`;

  const pack = { at: new Date().toISOString(), files, deals: res.deals.map((d) => ({ title: d.title, area: d.area, price: d.price, strategy: d.strategy, url: d.listingUrl, source: d.source })) };
  const list = res.deals.map((d, i) => `${i + 1}. ${d.title}, ${d.area} — ${d.price}\n   ${d.listingUrl}`).join('\n');
  // New deal-sourcing chats get it straight away; anyone else's pack waits for your approval.
  let auto = !config.approval?.enabled || (L.auto && !L.savedContact);
  if (auto) {
    try {
      await botSend(chat, note);
      await sendPackFile(chatId, path.join(paths.packsDir, files.client), L.name);
      await packSent(chatId, pack);
    } catch (err) {
      // Couldn't send it (e.g. LinkedIn signed out): it waits for you instead, so it's never lost.
      auto = false;
      note = `${note}\n\n(Couldn't send it automatically: ${err.message})`;
    }
  }
  if (!auto) {
    L.stage = 'sent';
    L.pendingPack = pack;
    saveJson(paths.leads, leads);
    await alert(chatId, L.name, `📦 *Deal pack ready for ${L.name}* (${res.deals.length} deals) — approve to send it\n\n${list}\n\n*Draft:*\n${note}`, null, { draft: [note], latest: `Deal pack for ${L.name}`, packFor: chatId, packFile: files.client });
    activity.log('pack', `📦 Deal pack for ${L.name} (${res.deals.length} deals) is waiting for your approval`, { chatId });
  }

  await client
    .sendMessage(homebaseId || myId, new MessageMedia('application/pdf', ownerPdf, `Deals for ${L.name} (with links).pdf`), {
      sendMediaAsDocument: true,
      caption: `${BOT_TAG} 📦 *Deal pack for ${L.name}* (${res.deals.length} deals, ${deals.reduce((n, d) => n + d.photoData.length, 0)} photos)${auto ? ' — sent' : ' — waiting for your approval'}\n\n${list}\n\n_Your copy has the listing links; theirs (an HTML file) doesn't. Preview theirs on the dashboard._`,
    })
    .catch(() => tellMe(`📦 *Deal pack for ${L.name}*\n\n${list}`));
  // The full details (after NDA) as an HTML file for you too, kept under their name in the pipeline.
  if (!cloudMode)
    await client
      .sendMessage(homebaseId || myId, new MessageMedia('text/html', fs.readFileSync(path.join(paths.packsDir, files.full)).toString('base64'), `Full details for ${L.name} (after NDA).html`), {
        sendMediaAsDocument: true,
        caption: `${BOT_TAG} 📄 *Full details for ${L.name}* (addresses, listings, evidence). Send it to them once they've signed the NDA: tell me "send ${L.name} the full details".`,
      })
      .catch(() => {});
}

/** After the NDA: send the client the full details of their latest pack (or pack number `index`). */
async function sendFullPack(chatId, index) {
  const L = leads[chatId];
  if (!L) throw new Error("They aren't in the pipeline.");
  const packs = (L.packs ?? []).filter((p) => p.files?.full || p.files?.owner);
  const pack = index ? L.packs?.[index - 1] : packs.at(-1);
  if (!pack) throw new Error(`No deal pack with full details for ${L.name} yet.`);
  // Official WhatsApp can't send HTML files: the PDF with the same details is sent there instead.
  const file = cloudMode || !pack.files.full ? pack.files.owner : pack.files.full;
  if (!file || !fs.existsSync(path.join(paths.packsDir, file))) throw new Error(`The full-details file for ${L.name} is missing.`);
  if (channelOf(chatId) === 'whatsapp' && waStatus !== 'ready') throw new Error("WhatsApp isn't connected right now.");
  const note = (await writeAsOwner({ config, styleGuide: style.guide, contactName: L.name, history: await channelHistory(chatId, 12), instruction: "You're sending them the full details of the deals now the NDA is signed (addresses, listings and evidence in the file). Say so briefly and remind them to do their own due diligence. Short." }).catch(() => null)) || 'Here are the full details as promised. Make sure you do your own due diligence too';
  await sendText(chatId, note);
  await sendPackFile(chatId, path.join(paths.packsDir, file), `${L.name} (full details)`);
  pack.fullSentAt = new Date().toISOString();
  saveJson(paths.leads, leads);
  activity.log('pack', `📄 Full details (after NDA) sent to ${L.name}`, { chatId });
  await homebase.logActivity(L.contactId, '📄 Full deal details sent after NDA');
  return `sent ${L.name} the full details`;
}

/** Record a deal pack as sent: pipeline stage, CRM activity, planner. */
async function packSent(chatId, pack) {
  const L = leads[chatId];
  if (!L) return;
  delete L.pendingPack;
  L.packs = [...(L.packs ?? []), pack];
  L.stage = 'sent';
  saveJson(paths.leads, leads);
  activity.log('pack', `📦 Deal pack #${L.packs.length} (${pack.deals.length} deals) sent to ${L.name}`, { chatId });
  await homebase.logActivity(L.contactId, `📦 Deal pack #${L.packs.length} sent on WhatsApp:\n${pack.deals.map((d, i) => `${i + 1}. ${d.title}, ${d.area} — ${d.price}`).join('\n')}`);
  await syncHomebase(chatId);
}

// ---------- your network: investors ↔ people who need investment ----------
async function trackNetwork(chatId, person, result, recent) {
  if (!result || config.network?.enabled === false) return;
  const lead = result.lead || {};
  // A deal-sourcing client is an investor too: what they want to buy is what they invest in.
  const fromLead = lead.isLead ? { strategies: lead.strategy, areas: lead.areas, budget: lead.budget, finance: lead.finance, notes: lead.lookingFor } : {};
  const role = result.role !== 'other' ? result.role : lead.isLead ? 'investor' : 'other';
  if (role === 'other' && !network.get(chatId)) return;
  const { person: p, changed } = network.remember(chatId, {
    name: person.name,
    number: person.number,
    role,
    investorProfile: { ...fromLead, ...Object.fromEntries(Object.entries(result.investorProfile || {}).filter(([, v]) => v)) },
    seeking: result.seeking,
    source: 'chat',
  });
  if (changed.seeking && network.isSeeker(p)) {
    activity.log('client', `🧭 ${p.name} needs investment: ${needText(p)}. Checking your investors…`, { chatId });
    queueMatch(chatId);
  }
  if (changed.investor && network.isInvestor(p)) {
    for (const s of network.seekers()) if (s.id !== chatId) queueMatch(s.id);
  }

  // Did an investor answer an opportunity we offered them?
  const offer = network.offersTo(chatId).at(-1);
  if (offer && result.introInterest === 'yes') {
    const seeker = network.get(offer.seekerId);
    network.updateMatch(offer.id, { status: 'interested' });
    const picture = await chatPicture(person, recent, 'Interested in an introduction');
    await alert(chatId, person.name, `🤝 *${person.name} is interested* in ${seeker?.name || 'your contact'}'s opportunity (${seeker ? needText(seeker) : ''}).\n\nIntroduce them: message ${seeker?.name || 'them'}${seeker?.number ? ` (+${seeker.number})` : ''} and make the connection.`, picture);
    await homebase.addTodo(`Introduce ${person.name} (investor) to ${seeker?.name || 'contact'}`);
    activity.log('client', `🤝 ${person.name} wants an introduction to ${seeker?.name || 'your contact'}`, { chatId });
  } else if (offer && result.introInterest === 'no') {
    network.updateMatch(offer.id, { status: 'declined' });
    activity.log('client', `${person.name} passed on ${network.get(offer.seekerId)?.name || 'the'} opportunity`, { chatId });
  }
}

function queueMatch(seekerId) {
  clearTimeout(matchTimers.get(seekerId));
  matchTimers.set(
    seekerId,
    setTimeout(() => {
      matchTimers.delete(seekerId);
      runMatching(seekerId).catch((err) => activity.log('error', `Matching failed: ${err.message}`, { chatId: seekerId }));
    }, 15_000),
  );
}

async function runMatching(seekerId) {
  const seeker = network.get(seekerId);
  if (!network.isSeeker(seeker)) return;
  const needKey = needText(seeker);
  // Investors not yet matched with this need.
  // Each investor is suggested once per person (a reworded need isn't a new one), at most once a day.
  if (Date.now() - (handled[`matchrun:${seekerId}`] || 0) < 24 * 3_600_000) return;
  const candidates = network.investors(seekerId).filter((i) => !network.findMatch(seekerId, i.id) && !skippedChats.has(i.id));
  if (!candidates.length) return;
  handled[`matchrun:${seekerId}`] = Date.now();
  saveJson(paths.handled, handled);
  const found = await matchInvestors({
    config,
    seeker: { need: seeker.seeking, summary: seeker.summary || '' },
    investors: candidates.map((i) => ({ id: i.id, ...i.investor, summary: i.summary || '' })),
  });
  const minScore = config.network?.minScore ?? 60;
  const best = found.filter((m) => m.score >= minScore).slice(0, config.network?.maxSuggestionsPerNeed ?? 3);
  if (!best.length) {
    activity.log('system', `No investor in your network fits ${seeker.name}'s need yet (${needKey})`, { chatId: seekerId });
    return;
  }
  for (const m of best) {
    const investor = network.get(m.investorId);
    const existing = network.findMatch(seekerId, m.investorId);
    const match = existing
      ? network.updateMatch(existing.id, { status: 'suggested', score: m.score, reason: m.reason, needKey })
      : network.addMatch({ seekerId, investorId: m.investorId, score: m.score, reason: m.reason, needKey });
    // An anonymous message to the investor, for you to approve.
    let history = [];
    try {
      const chat = await getChat(m.investorId);
      history = (await chat.fetchMessages({ limit: 15 })).map((x) => ({ fromMe: x.fromMe, text: describe(x) }));
    } catch {
      // never chatted on WhatsApp: start fresh
    }
    const teaser =
      (await writeAsOwner({
        config,
        styleGuide: style.guide,
        contactName: investor.name,
        history,
        instruction: `Tell them about an investment opportunity that fits what they look for, and ask if they'd like to hear more. The opportunity: ${needKey}. Do NOT name or describe the other person in a way that identifies them, and don't share any contact details. ONE short casual message, two sentences at most, no long dashes, no lists.`,
      }).catch(() => null)) || `Got something that might suit you: ${needKey}. Want me to send over more details?`;
    await alert(
      m.investorId,
      investor.name,
      `🤝 *Possible match* (${m.score}/100)\n*Needs investment:* ${seeker.name} — ${needKey}\n*Your investor:* ${investor.name} — ${investorText(investor)}\n*Why:* ${m.reason}\n\n*Draft to ${investor.name}* (doesn't name ${seeker.name}):\n${teaser}`,
      null,
      { draft: [teaser], matchId: match.id, latest: `Possible match for ${seeker.name}: ${needKey}` },
    );
    activity.log('client', `🤝 Possible match: ${seeker.name} ↔ ${investor.name} (${m.score}/100) — draft waiting for your approval`, { chatId: m.investorId });
  }
}

/** Read your recent chats and remember who's an investor and who needs investment. */
async function scanNetwork() {
  if (scanState.running) return;
  if (waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected.');
  const chats = (await client.getChats())
    .filter((c) => !c.isGroup && c.id._serialized !== homebaseId && c.id._serialized !== myId)
    .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
    .slice(0, config.network?.scanChats ?? 80);
  scanState = { running: true, done: 0, total: chats.length, found: 0, at: new Date().toISOString() };
  activity.log('system', `🔍 Reading ${chats.length} chats to find your investors and people seeking investment…`);
  for (const chat of chats) {
    const id = chat.id._serialized;
    const known = network.get(id);
    scanState.done++;
    if (await within(10_000, isSkipped(chat), false)) continue; // labelled Skip
    if (known && known.source !== 'scan' && Date.now() - Date.parse(known.updatedAt || 0) < 7 * 86_400_000) continue;
    try {
      const msgs = await chat.fetchMessages({ limit: 60 });
      const history = msgs.map((m) => ({ fromMe: m.fromMe, text: describe(m) })).filter((m) => !m.text.startsWith(BOT_TAG));
      if (history.length < 2) continue;
      const r = await readPerson({ config, contactName: chat.name, history });
      if (!r || r.role === 'other') continue;
      const contact = await chat.getContact().catch(() => null);
      network.remember(id, { name: chat.name, number: contact?.number, role: r.role, investorProfile: r.investorProfile, seeking: r.seeking, summary: r.summary, source: 'scan' });
      scanState.found++;
    } catch (err) {
      console.error('Scan error:', err.message);
    }
  }
  scanState = { ...scanState, running: false };
  activity.log('system', `🔍 Network scan done: ${scanState.found} investors / people seeking investment found in ${scanState.total} chats`);
  for (const s of network.seekers()) queueMatch(s.id);
}

// ---------- WhatsApp Business labels ----------
// Chats you label "Skip" (WhatsApp Business → chat → Label) are left alone completely.
const labelCache = new Map(); // chatId -> { at, names }
async function chatLabels(chat) {
  const id = chat.id._serialized;
  const hit = labelCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return hit.names;
  const labels = await chat.getLabels().catch(() => []);
  const names = labels.map((l) => String(l.name || '').trim().toLowerCase());
  labelCache.set(id, { at: Date.now(), names });
  return names;
}
const DEAL_PRO_OPENER = /just launched a system|check it out and give me your (honest )?feedback|new launch and what your thoughts|here is the website\. there is a video/i;
async function isProspect(chat) {
  const want = (config.prospectLabels ?? ['Deal Pro prospect', 'Deal Pro prospects', 'Deal Pro']).map((x) => String(x).trim().toLowerCase());
  return (await chatLabels(chat)).some((n) => want.includes(n));
}

const skippedChats = new Set(); // chats labelled Skip (also kept out of the network and matching)
async function isSkipped(chat) {
  const skip = (config.skipLabels ?? ['Skip']).map((x) => String(x).trim().toLowerCase());
  const id = chat.id._serialized;
  const yes = (await chatLabels(chat)).some((n) => skip.includes(n)) || inList({ number: id, name: chat.name }, config.blockList);
  if (yes) skippedChats.add(id);
  else skippedChats.delete(id);
  return yes;
}

// ---------- unread and archived chats ----------
// WhatsApp loads messages that came in while the bot was off without announcing each one, and
// archived chats are easy to miss. So the bot looks through every unread chat (archived too)
// when it starts and every few minutes, and answers whatever hasn't been answered yet.
// It also remembers when it was last running, so messages that came in while the Mac was off or
// the bot was updating are caught even if you've already read them on your phone.
let sweeping = false;
const lastAlive = Number(handled.__alive) || 0; // when the bot was last running (before this start)
let lastSweepAt = 0;
let sweepReport = null; // what the last full check found (for "Run messages")
setInterval(() => {
  handled.__alive = Date.now();
  saveJson(paths.handled, handled);
}, 60_000).unref();

let sweepStartedAt = 0;
async function sweepUnread(reason = 'check', { ownerAsked = false } = {}) {
  if (sweeping && Date.now() - sweepStartedAt > 4 * 60_000) sweeping = false; // a stuck check never blocks the next one
  if (sweeping || waStatus !== 'ready' || (config.unread?.enabled === false && reason !== 'catch up')) return 0;
  sweeping = true;
  sweepStartedAt = Date.now();
  // Every check looks at every chat (archived too) from the last 7 days: any chat that is unread,
  // marked as unread, or whose last message is theirs and hasn't been answered gets answered.
  const week = Date.now() - 7 * 86_400_000;
  const startedSweep = Date.now();
  // A full check ("Run messages", and every start, e.g. after an update) answers every chat whose
  // last message is theirs and that no reply actually went out to, even if an old draft is sitting
  // there. The quick check every few minutes only looks at what's new.
  const deep = reason === 'catch up' || reason === 'start';
  const repliedTo = (id) => handled[`sent:${id}`];
  let batchId = null;
  try {
    const unanswered = (c) => {
      const lm = c.lastMessage;
      if (!lm) return true; // not loaded: look properly
      const id = c.id._serialized;
      return !lm.fromMe && (deep ? repliedTo(id) !== lm.id?._serialized : handled[id] !== lm.id?._serialized);
    };
    const chats = (await within(60_000, client.getChats(), [])).filter(
      // unreadCount is -1 for a chat you marked as unread
      (c) => ((c.unreadCount || 0) !== 0 || ((c.timestamp || 0) * 1000 > week && unanswered(c))) && (!c.isGroup || config.replyToGroups) && ![homebaseId, myId].includes(c.id._serialized) && !/@(newsletter|broadcast)$/.test(c.id._serialized),
    );
    let queued = 0;
    const report = { at: new Date().toISOString(), checked: chats.length, replying: [], alreadyQueued: [], skipped: [], withYou: [], failing: [], upToDate: 0 };
    for (const chat of chats) {
      const chatId = chat.id._serialized;
      const label = chat.name || chatId.replace(/@.*/, '');
      const problem = replyProblems.get(chatId);
      if (problem) report.failing.push(`${label}: ${problem.error}`);
      if (pending.has(chatId) || replying.has(chatId)) {
        if (!problem) report.alreadyQueued.push(label);
        continue; // already about to be answered
      }
      if (await within(10_000, isSkipped(chat), false)) {
        report.skipped.push(label);
        continue; // labelled Skip
      }
      const msgs = await within(20_000, chat.fetchMessages({ limit: Math.min(Math.max(chat.unreadCount || 0, 1) + 8, 40) }), []);
      const last = [...msgs].reverse().find((m) => !m.fromMe && PERSON_TYPES.has(m.type));
      if (!last || msgs.at(-1)?.fromMe || (!deep && handled[chatId] === last.id._serialized) || (deep && repliedTo(chatId) === last.id._serialized)) {
        report.upToDate++;
        continue; // nothing from them, you already replied, or already answered
      }
      if (deep && handled[`notify:${chatId}`] === last.id._serialized) {
        report.withYou.push(`${label} (a topic you answer yourself)`);
        continue;
      }
      // (When you press Run messages or say "respond to everyone", you're asking: those get answered too.)
      if (!ownerAsked && [...alertsByNo.values()].some((t) => t.chatId === chatId && !t.handled && t.draft?.length)) {
        // A draft is waiting for your approval: it's only ever sent when you say so.
        report.withYou.push(`${label} (draft waiting for your approval)`);
        continue;
      }
      if (deep && handled[chatId] === last.id._serialized) {
        // Only a draft or alert was made for this one, nothing was sent: answer it properly now.
        delete handled[chatId];
        for (const t of alertsByNo.values()) if (t.chatId === chatId && !t.handled) Object.assign(t, { handled: true, superseded: true });
        saveAlerts();
      }
      if (handled[`fwd:${chatId}`] === last.id._serialized && (config.mode === 'off' || isWaitingOnYou(chatId) || inList({ name: chat.name, number: chatId }, config.excludeList))) {
        report.withYou.push(label);
        continue; // still with you
      }
      report.replying.push(`${label}: "${clip(describe(last), 60)}"`);
      const contact = await within(10_000, chat.getContact(), null);
      const name = contact?.name || contact?.pushname || chat.name || contact?.number || 'Someone';
      const ageHours = (Date.now() / 1000 - last.timestamp) / 3600;
      const veryOld = !deep && ageHours > (config.unread?.autoMaxAgeHours ?? 72);
      const isNew = !contact?.isMyContact;
      let delay;
      if (config.approval?.enabled) delay = rand((everyoneAuto() || isNew || leads[chatId]?.auto || handled[`auto:${chatId}`]) && !veryOld ? config.approval.instantDelaySeconds ?? [3, 8] : config.approval.draftDelaySeconds ?? [5, 15]);
      else delay = rand(config.replyDelaySeconds ?? [10, 40]);
      // Spread them out so a backlog isn't answered all at once.
      if (!batchId && (ownerAsked || reason === 'start')) {
        batchId = `b${Date.now()}`;
        replyBatches.set(batchId, { title: ownerAsked ? 'Run messages' : 'After starting up', total: 0, lines: [] });
      }
      if (batchId) replyBatches.get(batchId).total++;
      scheduleReply(chatId, { dueAt: Date.now() + (ownerAsked ? rand([2, 5]) : delay) + queued * 8_000, name, number: contact?.number || (/@c\.us$/.test(chatId) ? chatId.replace(/@.*/, '') : ''), isNew, approvalOnly: veryOld && !ownerAsked, ownerAsked, batch: batchId });
      if (textOf(last)) lastFromThem.set(chatId, describe(last));
      activity.log('in', `${name}${chat.archived ? ' (archived)' : ''}: ${clip(describe(last), 200)} — ${chat.unreadCount > 0 ? 'unread' : chat.unreadCount < 0 ? 'marked unread' : 'not answered'} ${ageHours < 1 ? `${Math.round(ageHours * 60)} min` : `${Math.round(ageHours)} h`}${veryOld ? ', old so it becomes a draft for you' : ''}`, { chatId });
      queued++;
    }
    if (queued || reason === 'start') activity.log('system', `Missed-message check (${reason}${reason === 'start' && lastAlive ? `, bot was last running ${new Date(lastAlive).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}): ${queued} chat${queued === 1 ? '' : 's'} to answer${chats.some((c) => c.archived) ? ', including archived' : ''}`);
    lastSweepAt = startedSweep;
    if (reason !== 'every few minutes') sweepReport = report;
    if (reason === 'start' && queued) {
      const note = `After starting up I found ${queued} unanswered chat${queued === 1 ? '' : 's'}: ${report.replying.map((x) => x.split(':')[0]).join(', ')}. I'll tell you what was actually sent once they're done.`;
      logChat('bot', note, 'dashboard');
      tellMe(note).catch(() => {});
    }
    return queued;
  } catch (err) {
    console.error('Unread check failed:', err.message);
  } finally {
    sweeping = false;
  }
}
setInterval(() => sweepUnread('every few minutes'), (config.unread?.sweepMinutes ?? 5) * 60_000).unref();

// ---------- staying on top of clients ----------
// Every 30 minutes (and when you press Run messages or "Who's waiting?") the bot reads each active client's
// chat and works out whether they're waiting on you: for deals it starts the search itself; for things only
// you can send (the full pack after the NDA, photos, paperwork) it makes a task and tells you, once per chaser.
let followRunning = false;
let followReport = null;
let taskRunAll = false;
/** Bump when the "who's waiting" rules change, so every chat is looked at again once. */
const FOLLOW_V = 2;
async function followThrough(reason = 'every 30 minutes', { force = false, days = 0 } = {}) {
  if (followRunning || !config.broker?.enabled || config.mode === 'off') return followReport;
  followRunning = true;
  const report = { at: new Date().toISOString(), reason, checked: 0, searching: [], needsYou: [], notReady: [], upToDate: 0 };
  try {
    const lookBack = days > 0 ? Math.min(days, 730) : config.broker?.followUpDays ?? 21;
    const recentCutoff = Date.now() - lookBack * 86_400_000;
    const active = Object.entries(leads)
      .filter(([, L]) => !L.supplier && Date.parse(L.last?.at || L.updatedAt || 0) > recentCutoff)
      .sort(([, a], [, b]) => Date.parse(b.last?.at || b.updatedAt || 0) - Date.parse(a.last?.at || a.updatedAt || 0))
      .slice(0, days > 21 ? 200 : 40);
    report.lookBack = lookBack;
    for (const [chatId, L] of active) {
      if (L.stage === 'searching' || queuedSearches.has(chatId)) continue; // already on it
      const li = channelOf(chatId) === 'linkedin';
      if (li ? linkedin.status().state !== 'ready' : waStatus !== 'ready') continue;
      const history = (await within(20_000, channelHistory(chatId, 30), [])) || [];
      if (!history.length) continue;
      // Only look again when the chat has changed (or you asked).
      const key = history.slice(-4).map((m) => `${m.fromMe ? 1 : 0}${m.text}`).join('|').slice(-600);
      if (!force && L.followUp?.key === key && L.followUp?.v === FOLLOW_V) {
        report.upToDate++;
        continue;
      }
      report.checked++;
      const r = await within(60_000, waitingOnUs({ config, contactName: L.name, history, details: L.details || {}, packs: L.packs || [] }), null);
      if (!r) continue;
      // Acted on this exact chat already (an agent emailed this time round counts only with the current rules).
      const already = L.followUp?.key === key && L.followUp?.acted && (L.followUp?.v === FOLLOW_V || r.waitingFor !== 'agent_check' || L.followUp?.waitingFor === 'agent_check');
      L.followUp = { key, at: new Date().toISOString(), waitingFor: r.waiting ? r.waitingFor : 'nothing', summary: r.summary, acted: already, v: FOLLOW_V };
      saveJson(paths.leads, leads);
      if (!r.waiting || ['nothing', 'answer'].includes(r.waitingFor)) continue; // unanswered questions: the message check answers those
      if (already) continue; // you've been told about this exact chaser
      if (r.waitingFor === 'agent_check') {
        // You promised to check something with the agent (an off-licence, vacancy, floorplan…): email the agent
        // now if their email is known, and make it a task either way.
        let emailed = [];
        let why = '';
        if ((email.ready() && emailInstantly()) || enquiriesOn()) {
          const pk = packForTask({ chatId, text: `${r.dealHint || ''} ${r.question || ''}` });
          const info = (await within(20_000, packDealInfoFull(chatId, pk), [])) || []; // with addresses, so a postcode like E16 matches
          const words = String(r.dealHint || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [];
          const deals = info.map((d, i) => ({ n: i + 1, hits: words.filter((w) => `${d.title} ${d.area} ${d.address || ''}`.toLowerCase().includes(w)).length })).filter((x) => x.hits);
          const best = deals.length ? Math.max(...deals.map((x) => x.hits)) : 0;
          const picks = deals.filter((x) => x.hits === best).map((x) => x.n);
          if (!picks.length) why = `I couldn't tell which property in their packs "${r.dealHint}" is, so I didn't email anyone.`;
          for (const n of picks.slice(0, 3)) {
            try {
              const c = await contactAgent(chatId, n, r.question, pk);
              emailed.push(...c.done);
              if (c.why) why += `${why ? ' ' : ''}${c.why}`;
            } catch (err) {
              why += `${why ? ' ' : ''}Deal ${n}: ${err.message}`;
            }
          }
        } else why = 'Email isn\'t set up and website enquiries are off, so I couldn\'t contact the agent.';
        if (!tasks.some((t) => t.chatId === chatId && t.status === 'open' && t.followUpKey === key)) {
          const t = addTask(chatId, L.name, `${r.summary}${r.question ? ` Ask: ${r.question}` : ''}${emailed.length ? ` (emailed ${emailed.join(', ')})` : ''}`);
          t.followUpKey = key;
          saveTasks();
        }
        report.needsYou.push(`${L.name}: ${r.summary}`);
        await tellMe(`⏳ *${L.name} is waiting on you*: ${r.summary}${r.since ? `\nThey said: "${r.since}"` : ''}\n${emailed.length ? `✉️ I've contacted the agent (${emailed.join(', ')}) to ask: ${r.question}. When they reply, tell ${L.name}.` : `It's in Your tasks.${why ? ` ${why}` : ''}`}`).catch(() => {});
      } else if (['deals', 'more_deals'].includes(r.waitingFor)) {
        const missing = (config.broker?.requiredFields ?? ['strategy', 'areas', 'budget']).filter((f) => !String(L.details?.[f] || '').trim());
        if (missing.length) {
          report.notReady.push(`${L.name}: needs their ${missing.join(', ')}`);
          await tellMe(`⏳ *${L.name}* is waiting for deals, but I can't search until I know their ${missing.join(', ')}. ${r.since ? `They said: "${r.since}"` : ''}`).catch(() => {});
        } else {
          if (L.dealProReferral && !wantsToRent(L.details || {})) delete L.dealProReferral;
          queueSearch(chatId, { force: true });
          report.searching.push(L.name);
          activity.log('search', `⏳ ${L.name} is waiting for deals (${r.summary}): searching now`, { chatId });
          await tellMe(`⏳ *${L.name}* is waiting for deals${r.since ? ` ("${r.since}")` : ''}: I've started a search (${engineName()}), and the pack goes to them when it's ready.`).catch(() => {});
        }
      } else {
        // Full details, photos or paperwork: only you can send these (the NDA, landlord consent), so make sure
        // there's a task for it and tell you.
        const hasFull = (L.packs || []).some((p) => p.files?.full);
        const how =
          r.waitingFor === 'full_details' && hasFull
            ? `Once they've signed the NDA, reply "send ${L.name} the full details" (or press Send full details on their card).${r.email ? ` They asked for it at ${r.email}.` : ''}`
            : r.waitingFor === 'full_details'
              ? 'There\'s no full-details pack saved for them: open their chat to sort it.'
              : r.waitingFor === 'photos'
                ? 'Open the task on the dashboard (Your tasks) to label and send their photos.'
                : 'Open their chat to sort it.';
        if (!tasks.some((t) => t.chatId === chatId && t.status === 'open' && t.followUpKey === key)) {
          const t = addTask(chatId, L.name, `${r.summary}${r.promised ? ` (you said: ${r.promised})` : ''}`);
          t.followUpKey = key;
          saveTasks();
        }
        report.needsYou.push(`${L.name}: ${r.summary}`);
        await tellMe(`⏳ *${L.name} is waiting on you*: ${r.summary}${r.since ? `\nThey said: "${r.since}"` : ''}${r.promised ? `\nYou said: ${r.promised}` : ''}\n${how}`).catch(() => {});
      }
      L.followUp.acted = true;
      saveJson(paths.leads, leads);
    }
  } catch (err) {
    console.error('Client follow-through failed:', err.message);
  } finally {
    followRunning = false;
    followReport = report;
  }
  if (report.searching.length || report.needsYou.length || report.notReady.length) activity.log('system', `Who's waiting: ${report.searching.length} searching, ${report.needsYou.length} need you, ${report.notReady.length} missing details (checked ${report.checked})`);
  return report;
}
setInterval(
  () =>
    followThrough()
      .then(() => (config.tasks?.auto !== false && !taskRunAll ? dashboardApi.taskDoAll({ auto: true }) : null))
      .then((d) => d && (d.done.length || d.needsOk.length) && tellMe(`🤖 Worked through your tasks:${d.done.length ? `\n${d.done.map((x) => `✅ ${x}`).join('\n')}` : ''}${d.needsOk.length ? `\n${d.needsOk.map((x) => `👍 ${x}`).join('\n')}\n(Press Do it on the dashboard to send those.)` : ''}`))
      .catch(() => {}),
  (config.broker?.followUpMinutes ?? 30) * 60_000,
).unref();
setTimeout(() => followThrough('start').catch(() => {}), 4 * 60_000).unref();

// ---------- Deal Pro prospects ----------
/** A prospect said yes to the free week (for a testimonial): put it in Your tasks so you can give them access. */
async function trackTrial(chatId, person, result) {
  const P = prospects[chatId];
  if (!P) return;
  const mail = String(result?.trialEmail || '').trim().match(/[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/i)?.[0] || '';
  if (!result?.trialAccepted && !(P.trial && mail && mail !== P.trial.email)) return;
  const text = (m) => `Give ${person.name} a free week of the full version of Deal Pro (they agreed to a testimonial in return). ${m ? `Their Deal Pro email: ${m}` : 'Email not given yet: the bot is asking for it.'}`;
  if (!P.trial) {
    const t = addTask(chatId, person.name, text(mail));
    P.trial = { acceptedAt: new Date().toISOString(), email: mail, taskId: t.id };
    saveJson(paths.prospects, prospects);
    activity.log('client', `🎁 ${person.name} accepted the free Deal Pro week${mail ? ` (${mail})` : ''}: added to Your tasks`, { chatId });
    await tellMe(`🎁 *${person.name}* said yes to a free week of Deal Pro in return for a testimonial. It's in Your tasks: give them access${mail ? ` (account email: ${mail})` : " (I'm asking which email they signed up with)"}.`).catch(() => {});
    await homebase.addTodo(`Give ${person.name} a free week of Deal Pro${mail ? ` (${mail})` : ''}`).catch(() => {});
  } else if (mail && mail !== P.trial.email) {
    P.trial.email = mail;
    saveJson(paths.prospects, prospects);
    const t = tasks.find((x) => x.id === P.trial.taskId && x.status === 'open');
    if (t) {
      t.text = text(mail);
      saveTasks();
    } else addTask(chatId, person.name, text(mail));
    await tellMe(`🎁 *${person.name}*'s Deal Pro email for the free week: ${mail} (updated in Your tasks).`).catch(() => {});
  }
}
async function trackProspect(chatId, person, interest) {
  const before = prospects[chatId]?.status;
  const status = interest && interest !== 'none' ? interest : before || 'new';
  if (interest === 'gave_feedback' && !prospects[chatId]?.feedbackAt) prospects[chatId] = { ...prospects[chatId], feedbackAt: new Date().toISOString() };
  prospects[chatId] = { ...prospects[chatId], name: person.name, number: person.number, status, updatedAt: new Date().toISOString(), since: prospects[chatId]?.since || new Date().toISOString() };
  saveJson(paths.prospects, prospects);
  // Deal Pro prospects live in their own "Deal Pro" CRM business in Qp Homebase.
  const crmStage = { new: 'lead', curious: 'lead', trying: 'contacted', signed_up: 'won', gave_feedback: 'won', not_interested: 'lost' }[status] || 'lead';
  const cid = await homebase.upsertContact({ contactId: prospects[chatId].contactId, channel: channelOf(chatId) }, { name: person.name, phone: person.number, notes: `Deal Pro prospect: ${status.replace('_', ' ')}`, crmStage, business: config.qpHomebase?.dealProBusiness || 'Deal Pro', source: 'WhatsApp' });
  if (cid && prospects[chatId].contactId !== cid) {
    prospects[chatId].contactId = cid;
    saveJson(paths.prospects, prospects);
  }
  if (status === before) return;
  const label = { curious: 'is interested in Deal Pro', trying: 'is trying Deal Pro / signing up', signed_up: 'has signed up to Deal Pro 🎉', gave_feedback: 'gave feedback on Deal Pro', not_interested: "isn't interested in Deal Pro right now" }[status];
  if (!label) return;
  activity.log('client', `Deal Pro prospect: ${person.name} ${label}`, { chatId });
  if (status === 'signed_up' || status === 'trying') {
    await tellMe(`🚀 *${person.name}* ${label}`);
    await homebase.addTodo(`Check in with ${person.name} about Deal Pro (${status === 'signed_up' ? 'signed up' : 'trying it'})`);
  }
}

// ---------- channels: WhatsApp Business and LinkedIn ----------
const channelOf = (chatId) => (String(chatId).startsWith('li:') ? 'linkedin' : 'whatsapp');
/** The chat for an ID, whichever app it's on (LinkedIn chats behave like WhatsApp ones). */
async function getChat(chatId) {
  if (channelOf(chatId) === 'linkedin') return linkedin.chat(chatId);
  return client.getChatById(chatId);
}
/** Recent messages as { fromMe, text }. */
async function channelHistory(chatId, limit = 20) {
  try {
    const chat = await getChat(chatId);
    return (await chat.fetchMessages({ limit })).map((m) => ({ fromMe: m.fromMe, text: describe(m) })).filter((m) => !m.text.startsWith(BOT_TAG));
  } catch {
    return [];
  }
}
/** Send a message as you (human typing pace) to any chat. */
async function sendText(chatId, text) {
  const chat = await getChat(chatId);
  return botSend(chat, text);
}
/** Send a deal pack file to a client on WhatsApp or LinkedIn. */
async function sendPackFile(chatId, file, name) {
  const html = file.endsWith('.html');
  if (channelOf(chatId) === 'linkedin') {
    const copy = path.join(paths.packsDir, `Deals for ${String(name).replace(/[^\w -]+/g, '')}.${html ? 'html' : 'pdf'}`);
    fs.copyFileSync(file, copy);
    try {
      return await linkedin.chat(chatId).sendFile(copy);
    } finally {
      fs.rmSync(copy, { force: true });
    }
  }
  botMedia.add(chatId);
  return recordSent(chatId, await client.sendMessage(chatId, new MessageMedia(html ? 'text/html' : 'application/pdf', fs.readFileSync(file).toString('base64'), `Deals for ${name}.${html ? 'html' : 'pdf'}`), { sendMediaAsDocument: true }), 'file');
}

// LinkedIn inbox (switch it on from the dashboard).
const linkedin = createLinkedIn({
  dir: path.join(here, `.linkedin${paths.profile === 'default' ? '' : `-${paths.profile}`}`),
  stateFile: path.join(here, `linkedin${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`),
  getConfig: () => config,
  log: console,
  onThread: ({ chatId, name: rawName, firstRun, message }) => {
    const name = cleanName(rawName) || 'Someone on LinkedIn';
    if (handled[chatId] === message.id._serialized || pending.has(chatId)) return;
    if (handled[`fwd:${chatId}`] === message.id._serialized) return;
    linkedin.remember(chatId.slice(3), name);
    activity.log('in', `${name} (LinkedIn): ${clip(describe(message), 300)}`, { chatId });
    inbox.push({ time: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), contactName: `${name} (LinkedIn)`, text: describe(message) });
    if (textOf(message)) lastFromThem.set(chatId, describe(message));
    // On the very first check, older unread LinkedIn messages become drafts for you, not automatic replies.
    scheduleReply(chatId, { dueAt: Date.now() + rand(config.approval?.instantDelaySeconds ?? [3, 8]), name, number: '', isNew: true, approvalOnly: firstRun });
  },
  onMine: (chatId) => {
    youRepliedAt.set(chatId, new Date());
    handled[`mine:${chatId}`] = Date.now();
    saveJson(paths.handled, handled);
    waitingOnYou.delete(chatId);
  },
});
if (config.linkedin?.enabled === true) linkedin.start().catch((err) => console.error('LinkedIn:', err.message));

async function isControlChat(chat) {
  if (chat.id._serialized === homebaseId) return true;
  if (chat.isGroup) return false;
  const contact = await chat.getContact();
  return Boolean(contact.isMe);
}

// ---------- learning ----------
/** "Learn from clients": read ONLY your client chats, and learn how you reply to clients (skipping anything the bot wrote). */
let learningClients = false;
async function learnClients() {
  if (learningClients) throw new HttpError(409, 'Already learning from your client chats: give it a few minutes.');
  if (waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected.');
  learningClients = true;
  try {
    const ids = new Set([
      ...Object.keys(leads),
      ...Object.values(leads).flatMap((L) => L.aliases || []),
      ...Object.keys(prospects),
      ...Object.keys(network.people()),
      ...Object.keys(handled).filter((k) => k.startsWith('topic:') && handled[k] === 'yes').map((k) => k.slice(6)),
    ]);
    const chats = [];
    let skippedBot = 0;
    for (const id of ids) {
      if (id === homebaseId || skippedChats.has(id)) continue;
      if (channelOf(id) === 'linkedin' && linkedin.status().state !== 'ready') continue;
      const chat = await within(15_000, getChat(id), null);
      if (!chat) continue;
      const name = leads[id]?.name || prospects[id]?.name || chat.name || id;
      chats.push({ id: { _serialized: id }, name, isGroup: false, timestamp: Date.parse(leads[id]?.updatedAt || 0) / 1000 || 0,
        fetchMessages: async (o) => (await within(30_000, chat.fetchMessages(o), [])).filter((m) => {
          if (m.fromMe && botSent.has(normText(m.body))) return (skippedBot++, false);
          return true;
        }) });
    }
    const fresh = await collectSamples(chats, { maxChats: 80, messagesPerChat: config.learn?.messagesPerChat ?? 300, log: (m) => console.log(m) });
    const all = Object.values(fresh.chats).flatMap((c) => c.samples.map((s) => ({ chatName: c.name, ...s })));
    if (all.length < 8) return { ok: true, message: `Only found ${all.length} replies written by you in ${chats.length} client chats, not enough to learn from yet.` };
    const guide = await learnStyle({ config, samples: sample(all, 500), focus: 'These are all conversations with CLIENTS of my property deal sourcing business (investors, landlords, agents). Describe how I talk to clients specifically: how I open, answer questions, explain fees and deals, handle objections, follow up and close. Be specific enough that a client could not tell it was not me.' });
    const answers = await learnClientAnswers({ config, samples: sample(all, 400) }).catch(() => []);
    if (guide) style = { ...style, guide, general: fresh.general, chats: { ...style.chats, ...fresh.chats }, updatedAt: new Date().toISOString(), clientsOnly: true };
    saveStyle(STYLE_PATH, style);
    if (answers.length) memory.setScannedAnswers(answers);
    const note = `🧠 Learned from ${all.length} of your own replies across ${Object.keys(fresh.chats).length} client chats (left out ${skippedBot} messages the bot wrote).${answers.length ? `\n\nHow you answer clients, now used in every reply:\n${answers.slice(0, 12).map((a) => `• ${clip(a.question, 70)} → ${clip(a.answer, 110)}`).join('\n')}` : ''}`;
    logChat('bot', note, 'dashboard');
    tellMe(note).catch(() => {});
    activity.log('system', `Learned from your client chats: ${all.length} replies, ${answers.length} standard answers`);
    return { ok: true, message: note };
  } finally {
    learningClients = false;
  }
}

async function relearn({ announce = true } = {}) {
  // The business number learns only from your client chats (never from friends, family or the bot's own messages).
  if (config.broker?.enabled) {
    await learnClients();
    return;
  }
  if (announce) await tellMe('Reading your chats to learn how you text… this takes a few minutes.');
  const chats = await client.getChats();
  const skip = (c) => c.id._serialized === homebaseId || c.id._serialized === myId || inList({ name: c.name }, config.blockList) || skippedChats.has(c.id._serialized);
  const fresh = await collectSamples(chats, {
    maxChats: config.learn?.chats ?? 60,
    messagesPerChat: config.learn?.messagesPerChat ?? 300,
    skip,
    log: (m) => console.log(m),
  });
  const all = Object.values(fresh.chats).flatMap((c) => c.samples.map((s) => ({ chatName: c.name, ...s })));
  if (all.length < 10) {
    await tellMe("I couldn't find enough of your messages to learn from yet. I'll copy your style from each chat as I go.");
    style = { ...fresh, guide: style.guide };
  } else {
    console.log(`Learning your style from ${all.length} examples…`);
    fresh.guide = (await learnStyle({ config, samples: sample(all, 600) })) ?? style.guide;
    style = fresh;
  }
  saveStyle(STYLE_PATH, style);
  if (announce) await tellMe(`Done. Learned from ${all.length} of your replies across ${Object.keys(style.chats).length} chats. Send !style to see what I picked up.`);
}

// ---------- WhatsApp client ----------
// The bot's AI: your OpenAI key first, your Claude subscription the moment OpenAI can't answer.
const aiProvider = (config.ai?.provider || 'openai').toLowerCase();
if (aiProvider === 'openai' && !(process.env.OPENAI_API_KEY || '').startsWith('sk-')) console.log('No OpenAI key set: replies use your Claude subscription.');

const QR_CODES_BEFORE_GIVING_UP = 5; // too many unscanned codes in a row makes WhatsApp block linking for a while
const executablePath = process.env.CHROME_PATH || undefined; // optional: use an installed Chrome instead of the downloaded one
const linkPhone = normalisePhone(config.linkWithPhoneNumber);
const showWindow = process.argv.includes('--show') || config.showWindow === true;
console.log(`Profile: ${paths.profile}${showWindow ? ' (showing the WhatsApp window)' : ''}`);

// "whatsapp": { "mode": "cloud" } uses the official WhatsApp Business Platform (see src/cloud.js);
// otherwise WhatsApp Web in a Chrome window, as before.
const cloudMode = config.whatsapp?.mode === 'cloud';
if (cloudMode) console.log('WhatsApp: official WhatsApp Business Platform (cloud mode)');
// By default WhatsApp runs in its own separate program (wa-host.js) that stays connected when the
// bot restarts or updates, so updating doesn't make WhatsApp log in again.
const hostMode = !cloudMode && config.whatsapp?.separateConnection !== false;
const client = cloudMode
  ? createCloudClient({ config: () => config, storeFile: path.join(here, `cloud-messages${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`) })
  : hostMode
  ? createHostClient({ here, profile: paths.profile, show: showWindow })
  : new Client({
  authStrategy: new LocalAuth({ dataPath: paths.authDir, clientId: paths.clientId }),
  userAgent: cloudMode || hostMode ? '' : await currentUserAgent(executablePath),
  qrMaxRetries: QR_CODES_BEFORE_GIVING_UP - 1,
  ...(linkPhone ? { pairWithPhoneNumber: { phoneNumber: linkPhone, showNotification: true } } : {}),
  puppeteer: {
    headless: !showWindow, // --show opens a real Chrome window with the bot's WhatsApp in it
    defaultViewport: null,
    executablePath,
    args: process.env.CHROME_NO_SANDBOX ? ['--no-sandbox'] : [],
  },
});

let qrCount = 0;
let everLoggedIn = false;
client.on('qr', async (qr) => {
  waStatus = 'waiting-for-scan';
  lastQr = qr;
  if (linkPhone) return; // linking with a pairing code instead
  qrCount++;
  activity.log('system', `Waiting for the QR code to be scanned (code ${qrCount} of ${QR_CODES_BEFORE_GIVING_UP}) — it's on the dashboard too`);
  console.clear();
  console.log(`Link this bot (profile "${paths.profile}") to WhatsApp — code ${qrCount} of ${QR_CODES_BEFORE_GIVING_UP}\n`);
  console.log('On the phone with the number you want the bot on:');
  console.log('  • WhatsApp:          Settings → Linked devices → Link a device');
  console.log('  • WhatsApp Business: ⋮ / Settings → Linked devices → Link a device');
  console.log('Scan straight away — each code only works for about 20 seconds, then a new one appears here.\n');
  qrcode.generate(qr, { small: true });
  try {
    const file = await saveAndOpenQr(qr, paths.qrImage);
    console.log(`\nThe same code is saved as a big image (opened in Preview): ${file}`);
  } catch (err) {
    console.log('(Could not save the QR image:', err.message + ')');
  }
});
client.on('code', (code) => {
  waStatus = 'waiting-for-scan';
  lastCode = code;
  activity.log('system', `Pairing code: ${code}`);
  console.log('\n────────────────────────────────────────');
  console.log(`  Pairing code:  ${code.slice(0, 4)}-${code.slice(4)}`);
  console.log('────────────────────────────────────────');
  console.log(`On the phone for +${linkPhone}: WhatsApp (or WhatsApp Business) → Linked devices → Link a device →`);
  console.log('"Link with phone number instead", then type the code above. A new code appears every 3 minutes.\n');
});
client.on('authenticated', () => {
  everLoggedIn = true;
  waStatus = 'linking';
  lastQr = null;
  lastCode = null;
  activity.log('system', 'Linked to WhatsApp, loading chats…');
  removeQrImage(paths.qrImage);
  console.log('Linked and logged in.');
});
client.on('auth_failure', (m) => console.error('Login failed:', m, '\nRun `npm run reset' + (paths.clientId ? ` -- ${paths.profile}` : '') + '` and start again.'));
client.on('needs-link', () => {
  waStatus = 'needs-link';
  activity.log('error', 'WhatsApp needs linking again: press "Link WhatsApp" on the dashboard when your phone is ready');
});
client.on('starting', () => {
  waStatus = 'starting';
  startingSince = Date.now();
});
let lastHostError = '';
client.on('host-error', (m) => {
  lastHostError = m;
  activity.log('error', m);
});
let waLoading = null; // { percent, message } while WhatsApp syncs after signing in
client.on('loading', (l) => {
  waLoading = l;
});
client.on('host-status', (st) => {
  if (st && st !== 'ready') waStatus = st; // "ready" is set by the ready handler
});
client.on('disconnected', (reason) => {
  waStatus = 'disconnected';
  activity.log('error', `WhatsApp disconnected: ${reason}`);
  if (hostMode) return; // the separate WhatsApp connection handles reconnecting and logouts itself
  if (!everLoggedIn || reason === 'LOGOUT') {
    // Logged out (from the phone, or WhatsApp ended the session), or the QR codes weren't scanned.
    // Don't keep showing codes (WhatsApp blocks linking after too many) and don't quit: wait for you.
    removeQrImage(paths.qrImage);
    waStatus = 'needs-link';
    console.error(`\nWhatsApp needs linking again (${reason === 'LOGOUT' ? 'it was logged out' : 'no code was scanned'}).`);
    console.error('Open the dashboard (http://localhost:' + dashboardPort + ') and press "Link WhatsApp" when your phone is ready.\n');
    activity.log('error', 'WhatsApp needs linking again: press "Link WhatsApp" on the dashboard when your phone is ready');
    client.destroy().catch(() => {});
    return;
  }
  console.error('Disconnected from WhatsApp:', reason, '– reconnecting in 10s');
  setTimeout(() => client.initialize().catch((err) => activity.log('error', `Reconnecting failed: ${err.message}`)), 10_000);
});

// The bot's Chrome window IS its WhatsApp connection. If it gets closed (or crashes), or start-up
// hangs, reopen it by itself instead of sitting there disconnected.
let reopening = false;
let startingSince = Date.now();
let shuttingDown = false;
async function reopenWhatsApp(why) {
  if (reopening || shuttingDown) return;
  reopening = true;
  waStatus = 'starting';
  startingSince = Date.now();
  console.log(`WhatsApp window ${why}: opening it again…`);
  activity.log('system', `WhatsApp window ${why}: reopening it (about a minute)`);
  try {
    await client.destroy().catch(() => {});
    await client.initialize();
  } catch (err) {
    activity.log('error', `Couldn't reopen WhatsApp: ${err.message}. Stop the bot (Ctrl + C) and start it again.`);
  } finally {
    reopening = false;
  }
}
setInterval(() => {
  if (shuttingDown || reopening) return;
  if (!cloudMode && !hostMode && client.pupBrowser && !client.pupBrowser.connected && !['waiting-for-scan', 'needs-link'].includes(waStatus)) reopenWhatsApp('was closed');
  else if (!hostMode && !cloudMode && waStatus === 'starting' && Date.now() - startingSince > 4 * 60_000 && everLoggedIn) reopenWhatsApp('was taking too long to load');
}, 15_000).unref();

let startupDone = false;
// Every minute while WhatsApp doesn't show as connected: ask the connection where it really is,
// so "Starting…" / "Scan the QR code" never sticks when it's actually connected.
if (hostMode) {
  setInterval(() => {
    if (waStatus === 'ready' || typeof client.resync !== 'function') return;
    client.resync().catch(() => {});
  }, 60_000).unref();
}
client.on('ready', async () => {
  everLoggedIn = true;
  // Connected: mark it straight away, so nothing (like a slow chat list) can leave it stuck on "Starting…".
  waStatus = 'ready';
  startingSince = Date.now();
  myId = client.info.wid._serialized;
  let chats = [];
  try {
    chats = await within(90_000, client.getChats(), []);
  } catch (err) {
    activity.log('error', `Couldn't load the chat list: ${err.message}`);
  }
  const wanted = (config.homebaseChat || '').trim().toLowerCase();
  // Official WhatsApp can't post in groups: alerts go to your personal number instead.
  const home = cloudMode ? (client.ownerChatId() ? { id: { _serialized: client.ownerChatId() }, name: 'your personal WhatsApp' } : null) : chats.find((c) => (c.name || '').trim().toLowerCase() === wanted);
  // Remember the alerts chat, so a slow chat list never loses it.
  homebaseId = home?.id._serialized || (!cloudMode && handled.__homebaseId) || undefined;
  if (home?.id?._serialized && !cloudMode && handled.__homebaseId !== homebaseId) {
    handled.__homebaseId = homebaseId;
    saveJson(paths.handled, handled);
  }
  if (!home && cloudMode) console.log('Set "cloud": { "ownerNumber": "+44…" } (your personal WhatsApp) so alerts reach you.');
  else if (!home) {
    console.log(`Couldn't find a chat called "${config.homebaseChat}". Alerts will go to your "Message yourself" chat instead.`);
  }
  console.log(`Bot is running as ${client.info.pushname} (mode: ${config.mode}). Alerts go to: ${home?.name ?? 'Message yourself'}`);
  // Reconnecting to WhatsApp later doesn't redo the start-up (no repeat "Bot is on" or duplicate searches).
  if (startupDone) {
    activity.log('system', 'Reconnected to WhatsApp');
    setTimeout(() => sweepUnread('start'), 10_000);
    return;
  }
  startupDone = true;
  if (homebase.enabled && !handled.__followUpsTidied) {
    const keep = Object.values(leads).filter((L) => L.contactId && L.callOn && L.callOn >= new Date().toLocaleDateString('en-CA')).map((L) => L.contactId);
    homebase.clearBotFollowUps(keep).then((n) => {
      if (n === null) return; // planner not running: try next start
      handled.__followUpsTidied = true;
      saveJson(paths.handled, handled);
      if (n) activity.log('system', `Qp Homebase: removed ${n} follow-up reminder(s) the bot had added (it now only updates the CRM)`);
    });
  }
  activity.log('system', `Bot is on as ${client.info.pushname} (+${client.info.wid.user}), mode ${config.mode}. Alerts go to ${home?.name ?? 'Message yourself'}`);
  await tellMe(`Bot is on${config.mode === 'off' ? ' but paused' : ''}. Just text me here if you need anything.`);

  // Restart any deal searches that were running when the bot last stopped.
  for (const [chatId, L] of Object.entries(leads)) {
    if (L.stage === 'searching') {
      // Interrupted by a restart: run it again, but only once (frequent restarts shouldn't burn your Claude limit).
      L.searchRestarts = (L.searchRestarts || 0) + 1;
      if (L.searchRestarts <= 1) queueSearch(chatId);
      else {
        Object.assign(L, { stage: restStage(L), searchedKey: criteriaKey(L.details), searchRestarts: 0 });
        saveJson(paths.leads, leads);
        activity.log('search', `${L.name}'s search was interrupted twice by restarts, so it wasn't started again. Use Run search when you're ready.`, { chatId });
      }
    } else if (L.retryAt) scheduleSearchRetry(chatId); // waiting for the Claude limit to reset
    else if (L.stage === 'new' && isReady(L.details || {}, config)) {
      // An earlier search that hit the Claude limit (before retries existed): try again once it has reset.
      const last = searchRuns.filter((r) => r.chatId === chatId).at(-1);
      if (last?.status === 'failed' && /limit/i.test(last.error || '') && Date.now() - Date.parse(last.finishedAt) < 3 * 86_400_000) {
        L.retryAt = new Date(Math.max(Date.parse(last.finishedAt) + 5 * 3_600_000, Date.now() + 60_000)).toISOString();
        scheduleSearchRetry(chatId);
      }
    }
  }

  // Pick up replies that were waiting when the bot last stopped.
  for (const [chatId, entry] of Object.entries(schedule)) {
    if (!pending.has(chatId)) scheduleReply(chatId, entry);
  }

  const ageDays = style.updatedAt ? (Date.now() - new Date(style.updatedAt)) / 86_400_000 : Infinity;
  if (!style.guide || ageDays > (config.learn?.relearnEveryDays ?? 7)) {
    relearn().catch((err) => console.error('Learning failed:', err.message));
  }

  // Answer anything left unread while the bot was off, archived chats included.
  setTimeout(() => sweepUnread('start'), 20_000);
});

// Incoming messages from other people.
// Message types a person actually sends. Everything else (security-code changes, business
// notification templates, call logs, deleted messages…) is WhatsApp itself, not someone to answer.
const PERSON_TYPES = new Set(['chat', 'image', 'video', 'ptt', 'audio', 'document', 'sticker', 'location', 'vcard', 'multi_vcard', 'list_response', 'buttons_response', 'template_button_reply']);
// ---------- calls: tell you straight away when someone rings your business number ----------
const callsSeen = new Map(); // chatId -> when you were last told (a ringing call and its "missed call" note count once)
async function notifyCall(from, { video = false, missed = false } = {}) {
  if (!from || /@(g\.us|broadcast|newsletter)$/.test(from) || from === homebaseId) return;
  if (Date.now() - (callsSeen.get(from) || 0) < 3 * 60_000) return;
  callsSeen.set(from, Date.now());
  const contact = await within(8_000, (async () => (await client.getChatById(from)).getContact())(), null);
  const lead = leads[from];
  const name = lead?.name || contact?.name || contact?.pushname || `+${numDigits(contact?.number || from)}`;
  const number = contact?.number ? ` (+${numDigits(contact.number)})` : '';
  const kind = video ? 'video call' : 'call';
  const what = missed ? `📞 *Missed ${kind}* from *${name}*${number}` : `📞 *${name}*${number} is ${video ? 'video ' : ''}calling you now`;
  const extra = lead ? `\n${short(lead.details) || 'In your pipeline'}${(lead.packs || []).length ? ` · ${lead.packs.length} pack(s) sent` : ''}` : '';
  activity.log('client', what.replace(/\*/g, ''), { chatId: from });
  await alert(from, name, `${what}${extra}\n\n_The bot doesn't answer calls. Call them back from WhatsApp Business._`).catch(() => tellMe(what).catch(() => {}));
  if (missed) await homebase.addTodo(`Call back ${name}${number}`).catch(() => {});
}
client.on('call', (c) => {
  if (c?.fromMe) return;
  notifyCall(c?.from, { video: !!c?.isVideo }).catch((err) => console.error('Call alert failed:', err.message));
});

client.on('message', (msg) => {
  if (msg.fromMe || msg.isStatus || msg.from === 'status@broadcast') return;
  // A missed call shows up as a "call log" message: tell you (once, even if you were told it was ringing).
  if (msg.type === 'call_log') {
    notifyCall(msg.from, { video: /video/i.test(msg.body || ''), missed: true }).catch((err) => console.error('Call alert failed:', err.message));
    return;
  }
  if (/@(newsletter|broadcast)$/.test(msg.from)) return; // channels and broadcast lists
  // You (from another number) approving or answering in the Qp Homebase group.
  if (homebaseId && msg.from === homebaseId) {
    if (config.approval?.othersInHomebaseCanApprove !== false) onControl(msg).catch((err) => console.error('Error handling homebase reply:', err));
    return;
  }
  if (!PERSON_TYPES.has(msg.type)) return;
  // Messages that arrived while the bot was off are delivered when it starts: never auto-answer
  // old ones. With approval on they become drafts for you; otherwise they're just noted.
  // Messages that arrived while the bot was off are answered too. Very old ones (older than
  // unread.autoMaxAgeHours) only ever become drafts for you, never an automatic reply.
  const ageHours = msg.timestamp ? (Date.now() / 1000 - msg.timestamp) / 3600 : 0;
  const veryOld = ageHours > (config.unread?.autoMaxAgeHours ?? 72);
  onIncoming(msg, veryOld ? { approvalOnly: true } : {}).catch((err) => console.error('Error handling message:', err));
});

// Everything you send: commands, answers in homebase, and your own replies (so the bot steps back and learns).
client.on('message_create', (msg) => {
  if (!msg.fromMe) return;
  onMine(msg).catch((err) => console.error('Error handling your message:', err));
});

async function onIncoming(msg, opts = {}) {
  const chat = await msg.getChat();
  const chatId = chat.id._serialized;
  if (chatId === homebaseId) return;
  if (await within(10_000, isSkipped(chat), false)) return; // labelled Skip: ignored completely

  const contact = await msg.getContact();
  const name = contact.name || contact.pushname || contact.number || 'Someone';
  const text = describe(msg);
  if (textOf(msg)) lastFromThem.set(chatId, text);
  if (leads[chatId]) leads[chatId].last = { text: clip(text, 160), fromMe: false, at: new Date().toISOString() };
  activity.log('in', `${name}${chat.isGroup ? ` in ${chat.name}` : ''}: ${clip(text, 300)}`, { chatId });
  inbox.push({ time: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), contactName: name, text });
  if (inbox.length > 500) inbox.shift();

  // Wait before replying (a set time after their latest message, or a short random pause),
  // so a burst of messages gets one reply, like a person would.
  // Approval mode (business number): a new number, or a deal sourcing lead already handled
  // automatically, is answered almost straight away; anything else is drafted for you quickly.
  const isNew = !contact.isMyContact;
  let delay;
  if (config.approval?.enabled) {
    const instant = !opts.approvalOnly && (everyoneAuto() || isNew || leads[chatId]?.auto || handled[`auto:${chatId}`]);
    delay = rand(instant ? config.approval.instantDelaySeconds ?? [3, 8] : config.approval.draftDelaySeconds ?? [5, 15]);
  } else {
    delay = config.replyAfterMinutes ? config.replyAfterMinutes * 60_000 : rand(config.replyDelaySeconds ?? [10, 40]);
  }
  scheduleReply(chatId, { dueAt: Date.now() + delay, name, number: contact.number || (/@c\.us$/.test(msg.from) ? msg.from.replace(/@.*/, '') : ''), isNew, approvalOnly: !!opts.approvalOnly || !!schedule[chatId]?.approvalOnly });
}

// ---------- schedule: calls, meetings, viewings and events, with reminders ----------
const eventsFile = path.join(here, `events${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
let events = loadJson(eventsFile, []);
const saveEvents = () => saveJson(eventsFile, events);
const eventWhen = (e) => Date.parse(`${e.date}T${e.time || '09:00'}:00`); // local time on this Mac
function eventLabel(e) {
  const d = new Date(eventWhen(e));
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}${e.time ? ` at ${e.time}` : ''}`;
}
/** Add (or update) something in the schedule. Same person + same day = the same booking, moved. */
function addEvent(e) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date || '')) return null;
  if (e.time && !/^\d{2}:\d{2}$/.test(e.time)) e.time = '';
  const same = events.find((x) => !x.cancelled && ((e.chatId && x.chatId === e.chatId && x.kind === e.kind && (x.date === e.date || (x.source !== 'manual' && Math.abs(eventWhen(x) - eventWhen(e)) < 7 * 86_400_000))) || (x.title === e.title && x.date === e.date)));
  if (same) {
    const moved = same.date !== e.date || (e.time && same.time !== e.time);
    Object.assign(same, { ...e, id: same.id, remindedAt: moved ? null : same.remindedAt, updatedAt: new Date().toISOString() });
    saveEvents();
    return moved ? same : null;
  }
  const ev = { id: `e${Date.now()}${Math.random().toString(36).slice(2, 6)}`, minutes: 30, ...e, createdAt: new Date().toISOString() };
  events.push(ev);
  events = events.filter((x) => eventWhen(x) > Date.now() - 30 * 86_400_000).slice(-500);
  saveEvents();
  return ev;
}
const KIND_ICON = { call: '📞', meeting: '🤝', viewing: '🏠', event: '📌' };
async function bookingFromChat(chatId, person, result) {
  const b = result?.booking;
  if (!b || b.kind === 'none' || !b.date) return;
  const ev = addEvent({ kind: b.kind, title: b.title || `${b.kind} with ${person.name}`, date: b.date, time: b.time, minutes: b.minutes || 30, place: b.place || '', who: person.name, chatId, source: 'chat' });
  if (!ev) return; // already in the schedule
  activity.log('client', `${KIND_ICON[ev.kind]} Added to your schedule: ${ev.title}, ${eventLabel(ev)} (${person.name})`, { chatId });
  await tellMe(`${KIND_ICON[ev.kind]} *Booked in:* ${ev.title}\n${eventLabel(ev)}${ev.place ? ` · ${ev.place}` : ''} · with ${person.name}\n_It's on the Schedule tab of the dashboard; I'll remind you ${config.schedule?.remindMinutes ?? 30} minutes before._`).catch(() => {});
}
// Reminders: before each booking, and a list of the day's bookings each morning.
setInterval(() => {
  const now = Date.now();
  const before = (config.schedule?.remindMinutes ?? 30) * 60_000;
  for (const e of events) {
    if (e.cancelled || e.remindedAt) continue;
    const at = eventWhen(e);
    if (e.time && at > now && at - now <= before) {
      e.remindedAt = new Date().toISOString();
      saveEvents();
      tellMe(`⏰ *In ${Math.round((at - now) / 60_000)} min:* ${KIND_ICON[e.kind] || '📌'} ${e.title}${e.who ? ` with ${e.who}` : ''}${e.place ? ` · ${e.place}` : ''}`).catch(() => {});
    }
  }
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (d.getHours() >= (config.schedule?.morningHour ?? 8) && handled.__agendaDay !== today) {
    handled.__agendaDay = today;
    saveJson(paths.handled, handled);
    const list = events.filter((e) => !e.cancelled && e.date === today).sort((a, b) => eventWhen(a) - eventWhen(b));
    if (list.length) tellMe(`🗓 *Today:*\n${list.map((e) => `${e.time || 'all day'} · ${KIND_ICON[e.kind] || '📌'} ${e.title}${e.who ? ` (${e.who})` : ''}`).join('\n')}`).catch(() => {});
  }
}, 60_000).unref();

// ---------- contracts: tell you when one arrives, or when it's time to send one ----------
const CONTRACT_FILE = /contract|agreement|\bnda\b|non[- ]?disclosure|heads of terms|reservation|tenancy|\bast\b|invoice|docusign|signed/i;
async function contractCheck(chatId, person, result, recent, lastInId) {
  // Their latest message(s): a document called "...agreement.pdf" counts even if the AI missed it.
  const theirs = [];
  for (let i = recent.length - 1; i >= 0 && !recent[i].fromMe; i--) theirs.unshift(recent[i]);
  const doc = theirs.find((m) => ['document', 'image'].includes(m.type) && CONTRACT_FILE.test(`${m.filename || m._data?.filename || ''} ${m.body || ''}`));
  let kind = result?.contract && result.contract !== 'none' ? result.contract : doc ? 'they_sent' : null;
  if (!kind || !lastInId || handled[`contract:${chatId}`] === lastInId) return;
  handled[`contract:${chatId}`] = lastInId;
  const about = result?.contractAbout || (doc ? `${doc.filename || doc._data?.filename || 'a document'}` : 'the paperwork');
  const L = leads[chatId];
  if (L) {
    L.contract = { kind, about, at: new Date().toISOString() };
    // A contract is being put in place: they move to "Subject to agreement".
    if (L.stage !== 'searching') L.stage = 'agreement';
    saveJson(paths.leads, leads);
    await within(15_000, syncHomebase(chatId));
  }
  saveJson(paths.handled, handled);
  const headline = kind === 'they_sent' ? `📄 *${person.name} has sent you a contract*: ${about}` : `✍️ *Time to send ${person.name} a contract*: ${about}`;
  const todo = kind === 'they_sent' ? `Review the contract from ${person.name}: ${about}` : `Send ${person.name} the contract: ${about}`;
  activity.log('client', headline.replace(/\*/g, ''), { chatId });
  await alert(chatId, person.name, `${headline}\n\n"${clip(theirs.map(describe).join('\n'), 300)}"\n\n_The bot won't agree or sign anything for you._`, await chatPicture(person, recent, kind === 'they_sent' ? 'Contract received' : 'Ready for a contract').catch(() => null));
  await homebase.addTodo(todo).catch(() => {});
  if (L?.contactId) await homebase.logActivity(L.contactId, headline.replace(/\*/g, ''), 'note').catch(() => {});
}

/** Answer a chat now (you asked): reads it, replies, and says what was actually sent or why not. */
async function answerNow(chatId, whoName) {
  const who = { chatId, name: whoName };
  // Answer it properly now: forget any draft or "already handled" mark for their latest message.
  delete handled[who.chatId];
  for (const t of alertsByNo.values()) if (t.chatId === who.chatId && !t.handled) Object.assign(t, { handled: true, superseded: true });
  saveAlerts();
  const chat = await getChat(who.chatId);
  const contact = await within(10_000, chat.getContact(), null);
  clearTimeout(pending.get(who.chatId));
  pending.delete(who.chatId);
  delete schedule[who.chatId];
  for (let i = 0; i < 90 && replying.has(who.chatId); i++) await sleep(1000);
  const person = { name: contact?.name || contact?.pushname || who.name, number: contact?.number || who.chatId.replace(/@.*/, ''), isNew: !contact?.isMyContact, approvalOnly: false, forced: true, channel: channelOf(who.chatId) };
  const started = Date.now();
  replying.add(who.chatId);
  try {
    await handleChat(chat, person);
  } finally {
    replying.delete(who.chatId);
  }
  // Say what actually happened, not what was meant to happen.
  const out = await replyOutcome(who.chatId, { ...person, name: who.name }, started);
  if (out.sent) return out.text.replace(/^✓ /, 'replied to ');
  throw new Error(`I didn't send anything to ${who.name}: ${person.outcome || "the AI didn't produce a reply (check the Activity log)"}.`);
}

/** You said what a voice note says: remember it with the message, then answer them properly. */
async function voiceNoteSaid(target, text) {
  const ids = target.voiceNote || [];
  ids.forEach((id, i) => (handled[`vn:${id}`] = i === ids.length - 1 ? text : '(see the next voice note)'));
  target.handled = true;
  saveAlerts();
  waitingOnYou.delete(target.chatId);
  saveJson(paths.handled, handled);
  activity.log('client', `🎤 You said ${target.name}'s voice note says: "${clip(text, 120)}"`, { chatId: target.chatId });
  const out = await answerNow(target.chatId, target.name).catch((err) => `⚠️ ${err.message}`);
  return tellMe(out.startsWith('⚠️') ? out : `✓ ${out}`);
}

// ---------- your tasks: things the bot told a client you'd do, with the tools to do them ----------
const tasksFile = path.join(here, `tasks${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
let tasks = loadJson(tasksFile, []);
const saveTasks = () => saveJson(tasksFile, tasks.slice(-300));
const PHOTO_TASK = /photo|picture|pic|image|label/i;
const AGENT_TASK = /agent|landlord|floor ?plan|room size|chase|call/i;
function addTask(chatId, name, text) {
  const hasPack = (leads[chatId]?.packs || []).length > 0;
  const kind = hasPack && AGENT_TASK.test(text) ? 'agents' : hasPack && PHOTO_TASK.test(text) ? 'photos' : 'general';
  const t = { id: `t${Date.now()}${Math.random().toString(36).slice(2, 6)}`, chatId, name, text, kind, status: 'open', at: new Date().toISOString() };
  tasks.push(t);
  saveTasks();
  return t;
}
/** Who markets each property in a client's latest pack (read from each listing once, then kept with the pack). */
async function packAgents(chatId, pk) {
  const L = leads[chatId];
  const pack = pk || latestPack(L);
  const info = await packDealInfoFull(chatId, pack);
  if (!pack) return [];
  pack.agents ??= [];
  for (const [i, d] of info.entries()) {
    if (pack.agents[i] || !d.url) continue;
    try {
      const res = await fetch(d.url, { signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36', Accept: 'text/html' } });
      const html = await res.text();
      // the page's own data (agent names, phone numbers) plus its visible text
      const data = [...new Set(html.match(/"[a-zA-Z]*(?:[Nn]umber|[Tt]elephone|[Pp]hone|[Bb]ranch|[Bb]rand|[Cc]ompany|[Ee]mail|[Aa]gent)[a-zA-Z]*"\s*:\s*"[^"]{2,100}"/g) || [])].slice(0, 120).join('\n');
      const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      const tel = [...new Set(html.match(/tel:[+\d ]{9,16}/g) || [])].join(' ');
      const c = await readAgentContact({ config, text: `${data}\n${tel}\n${text}` });
      // Most listings don't show an email: find the agency's own from its website.
      const found = c?.email ? '' : await within(30_000, findAgencyEmail(html, d.url, c?.agent || ''), '');
      pack.agents[i] = { agent: c?.agent || '', branch: c?.branch || '', phone: c?.phone || '', email: c?.email || found || '', ...(found ? { emailFrom: 'agency website' } : {}) };
    } catch (err) {
      pack.agents[i] = { agent: '', phone: '', email: '', error: err.message };
    }
  }
  // Earlier lookups that found no email: try the agency's website once.
  for (const [i, a] of pack.agents.entries()) {
    if (!a || a.email || a.websiteTried || !info[i]?.url) continue;
    a.websiteTried = true;
    const html = await fetch(info[i].url, { signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': BROWSER_UA } }).then((r) => r.text()).catch(() => '');
    const found = html && (await within(30_000, findAgencyEmail(html, info[i].url, a.agent || ''), ''));
    if (found) Object.assign(a, { email: found, emailFrom: 'agency website' });
  }
  saveJson(paths.leads, leads);
  return info.map((d, i) => ({ deal: i + 1, ...d, ...(pack.agents[i] || {}) }));
}
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
/** The agency's enquiry email, from its own website (linked from the listing or its branch page). '' if none found. */
async function findAgencyEmail(listingHtml, listingUrl, agentName = '') {
  const get = (u) => fetch(u, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': BROWSER_UA }, redirect: 'follow' }).then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const emailsIn = (h) => [...new Set((String(h).replace(/&#64;|\[at\]|\(at\)/gi, '@').match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((x) => x.toLowerCase()))]
    .filter((x) => !/(rightmove|zoopla|onthemarket|rightbiz|sentry|example|wixpress|w3\.org|schema\.org|\.(png|jpe?g|gif|webp|svg)$)/.test(x));
  const listHost = new URL(listingUrl).hostname.replace(/^www\./, '');
  // an email on the listing page itself (not the portal's own)
  const direct = emailsIn(listingHtml)[0];
  if (direct) return direct;
  const sites = new Set();
  const external = (h) => (String(h).match(/https?:\/\/[^"'\s<>\\]+/g) || []).map((u) => { try { return new URL(u); } catch { return null; } })
    .filter((u) => u && !u.hostname.includes(listHost) && !/(rightmove|zoopla|onthemarket|google|facebook|twitter|x\.com|instagram|linkedin|youtube|apple|gstatic|cloudfront|amazonaws|doubleclick|cookie|onetrust|schema\.org|w3\.org|jsdelivr|unpkg|cdn|media\.|static\.|tiktok|pinterest|trustpilot|gov\.uk)/i.test(u.hostname));
  const branch = (String(listingHtml).match(/\/estate-agents\/agent\/[^"'\s<>]+?\.html/) || [])[0];
  const pages = [listingHtml, branch ? await get(`https://www.rightmove.co.uk${branch}`) : ''];
  const brand = String(agentName).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  for (const h of pages) for (const u of external(h)) sites.add(u.origin);
  // Portals rarely link the agency's own site: look it up by name.
  if (!sites.size && agentName) {
    const town = (String(listingHtml).match(/"(?:branchDisplayName|displayAddress|locality)"\s*:\s*"([^"]{2,60})"/) || [])[1] || '';
    const q = encodeURIComponent([agentName, town, 'estate agents contact'].filter(Boolean).join(' '));
    const res = await get(`https://html.duckduckgo.com/html/?q=${q}`);
    for (const m of res.matchAll(/uddg=([^&"]+)/g)) {
      try {
        const u = new URL(decodeURIComponent(m[1]));
        if (external(u.href).length) sites.add(u.origin);
      } catch {}
      if (sites.size >= 3) break;
    }
  }
  const ranked = [...sites].sort((a, b) => (brand && b.replace(/[^a-z0-9]/gi, '').toLowerCase().includes(brand.slice(0, 8)) ? 1 : 0) - (brand && a.replace(/[^a-z0-9]/gi, '').toLowerCase().includes(brand.slice(0, 8)) ? 1 : 0));
  for (const origin of ranked.slice(0, 3)) {
    const host = new URL(origin).hostname.replace(/^www\./, '');
    for (const p of ['', '/contact', '/contact-us', '/contact/']) {
      const found = emailsIn(await get(origin + p));
      const best = found.find((x) => x.endsWith(host)) || found.find((x) => /^(info|enquiries|sales|lettings|hello|contact|office)@/.test(x));
      if (best) return best;
    }
  }
  return '';
}
/** Draft the email to the agent of one property in a client's latest pack: { to, subject, body, deal, address }. */
async function draftAgentEmail(chatId, deal, extra = '', pk = null, { needEmail = true } = {}) {
  const L = leads[chatId];
  const pack = pk || latestPack(L);
  const ag = await packAgents(chatId, pack);
  const d = ag[deal - 1];
  if (!d) throw new Error(`There's no deal ${deal} in ${L?.name || 'their'} ${pk ? 'pack' : 'latest pack'}.`);
  if (!d.email && needEmail) throw new Error(`I couldn't find an email address for the agent of deal ${deal} (${d.agent || 'agent unknown'}${d.phone ? `, phone ${d.phone}` : ''}), on the listing or their website. Call them instead.`);
  const price = pack?.deals?.[deal - 1]?.price || '';
  const ref = (String(d.url || '').match(/properties\/(\d+)/) || [])[1];
  const notes = [memory.person(chatId)?.summary, ...(memory.person(chatId)?.notes || [])].filter(Boolean).join(' ');
  const signature = [config.ownerName, config.email?.phone || (client.info?.wid?.user ? `+${client.info.wid.user}` : ''), config.email?.signature || ''].filter(Boolean).join('\n');
  const e = await writeAgentEmail({ config, property: { address: d.address || d.area, title: d.title, price, url: d.url, ref, strategy: pack?.deals?.[deal - 1]?.strategy || '' }, client: { strategy: L.details?.strategy || '', budget: L.details?.budget || '', finance: L.details?.finance || '', notes: `${L.details?.notes || ''} ${notes}`.trim() }, extra, signature });
  if (!e?.subject || !e?.body) throw new Error("The AI didn't write the email, so nothing was sent. Try again in a minute.");
  return { to: d.email || '', subject: e.subject, body: e.body, deal, address: d.address || d.area, agent: d.agent, url: d.url || '', phone: d.phone || '', title: d.title || '', question: extra };
}
// ---------- Enquiries on agents' websites ----------
const enquirer = createEnquirer({
  dir: path.join(here, `.enquiry-browser${paths.profile === 'default' ? '' : `-${paths.profile}`}`),
  shotsDir: path.join(paths.packsDir, 'enquiries'),
  log: console,
  choose: (x) => chooseEnquiryStep({ config, ...x }),
  answer: (x) => answerFormFields({ config, ...x }),
  accountsFile: path.join(here, `.site-accounts${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`),
  waitForEmail: (x) => waitForSiteEmail(x),
  me: () => ({ name: config.ownerName || '', email: email.address() || config.enquiries?.email || '', phone: config.enquiries?.phone || config.email?.phone || (client.info?.wid?.user ? `+${client.info.wid.user}` : ''), company: config.enquiries?.company || '' }),
});
const enquiriesOn = () => config.enquiries?.enabled !== false;
/**
 * Ask an agent about one deal for a client: an enquiry on the listing (Rightmove etc., in the bot's own
 * signed-in browser) and/or an email from your Gmail. Returns { done: [what was sent], why: 'what failed' }.
 */
async function contactAgent(chatId, n, question, pk) {
  const m = await draftAgentEmail(chatId, n, question, pk, { needEmail: false });
  const done = [];
  const why = [];
  if (enquiriesOn() && m.url) {
    const r = await within(150_000, enquirer.enquire({ url: m.url, message: m.body.trim(), label: `${leads[chatId]?.name || ''} deal ${n}` }), { ok: false, message: 'the website took too long' });
    if (r.ok) {
      recordAsk(chatId, { via: 'site', site: r.site || '', agent: m.agent, deal: n, address: m.address, title: m.title, question: question || m.subject, url: m.url });
      done.push(`an enquiry on the listing for deal ${n}`);
      activity.log('client', `🌐 Enquired on the listing for deal ${n} (${m.address}) for ${leads[chatId]?.name || ''}${r.proof ? ` · screenshot: /packs/${path.basename(r.proof)}` : ''}`, { chatId });
      noteOnTask(chatId, n, `Enquiry sent on the listing ${new Date().toLocaleDateString('en-GB')}`);
    } else why.push(`Deal ${n} website: ${r.message}.`);
  }
  if (m.to && email.ready() && emailInstantly()) {
    try {
      await sendAgentEmail(chatId, m);
      done.push(`${m.agent || m.to} by email (deal ${n})`);
    } catch (err) {
      why.push(`Deal ${n} email: ${err.message}`);
    }
  } else if (!m.to) why.push(`Deal ${n}: no agent email found${m.phone ? ` (phone ${m.phone})` : ''}.`);
  return { done, why: why.join(' ') };
}
/**
 * Do one of your tasks: contact the agents (website enquiry + email), send the full pack or photos
 * (only with sendToClient, i.e. you said yes), or start a search. Returns { ok, message, needsOk, done }.
 */
async function doTask(t, { sendToClient = false } = {}) {
  const L = leads[t.chatId];
  if (!L) return { ok: false, message: `${t.name} isn't in the pipeline, so there's nothing for me to work from.` };
  const history = t.plan ? [] : (await within(15_000, channelHistory(t.chatId, 25), [])) || [];
  const plan = t.plan || (await within(60_000, planTask({ config, task: t.text, client: { name: L.name, details: L.details }, packs: L.packs || [], history }), null));
  if (!plan) return { ok: false, message: "The AI didn't answer: try again in a minute." };
  t.plan = plan;
  const pk = packForTask({ chatId: t.chatId, text: `${t.text} ${plan.dealHint}`, notes: t.notes });
  const stamp = (line, done = false) => {
    t.log = [...(t.log || []), { at: new Date().toISOString(), line }].slice(-20);
    if (done) Object.assign(t, { status: 'done', doneAt: new Date().toISOString() });
    saveTasks();
  };
  if (plan.action === 'contact_agents') {
    if (!pk) return { ok: false, message: `No deal pack found for ${t.name}, so I don't know which agents to ask.` };
    const count = (pk.deals || []).length;
    const deals = (plan.deals || []).filter((n) => n >= 1 && n <= count);
    const picks = (deals.length ? deals : Array.from({ length: count }, (_, i) => i + 1)).slice(0, 8);
    const done = [];
    const why = [];
    for (const n of picks) {
      if (t.contacted?.[n]) continue; // already asked about this one
      const c = await contactAgent(t.chatId, n, plan.question || t.text, pk).catch((err) => ({ done: [], why: `Deal ${n}: ${err.message}` }));
      if (c.done.length) t.contacted = { ...(t.contacted || {}), [n]: new Date().toISOString() };
      done.push(...c.done);
      if (c.why) why.push(c.why);
    }
    if (!done.length) {
      stamp(`Tried to contact the agents: ${why.join(' ') || 'nothing new to send'}`);
      return { ok: false, message: `Couldn't reach the agents for ${t.name}: ${why.join(' ') || 'all of them were already contacted'}` };
    }
    stamp(`Contacted: ${done.join(', ')}`);
    t.waitingOnAgents = true;
    saveTasks();
    return { ok: true, done, message: `${t.name}: contacted ${done.join(', ')}.${why.length ? ` Not done: ${why.join(' ')}` : ''} When the agents reply, pass it on to ${t.name}.` };
  }
  if (plan.action === 'search_deals') {
    const missing = (config.broker?.requiredFields ?? ['strategy', 'areas', 'budget']).filter((f) => !String(L.details?.[f] || '').trim());
    if (missing.length) return { ok: false, message: `Can't search for ${t.name} until I know their ${missing.join(', ')}.` };
    queueSearch(t.chatId, { force: true });
    stamp(`Search started (${engineName()}); the pack goes to them when it's ready`, true);
    return { ok: true, message: `${t.name}: search started, the pack goes to them when it's ready.` };
  }
  if (plan.action === 'send_full_pack' || plan.action === 'send_photos') {
    const what = plan.action === 'send_full_pack' ? 'the full details pack (with addresses, after NDA)' : 'the property photos from their pack';
    // Sent on its own when the chat shows it's agreed (NDA signed, or you already said it's coming).
    const auto = plan.cleared && config.tasks?.askBeforeClient !== true;
    if (!sendToClient && !auto) {
      if (!t.needsOkAt) {
        t.needsOkAt = new Date().toISOString();
        saveTasks();
      }
      return { ok: false, needsOk: true, message: `This sends ${t.name} ${what}, and the chat doesn't show their NDA is signed. OK to send?` };
    }
    if (plan.action === 'send_full_pack') {
      const idx = pk ? L.packs.indexOf(pk) + 1 : 0;
      const msg = await sendFullPack(t.chatId, idx);
      stamp(msg, true);
      return { ok: true, message: `${t.name}: ${msg}.` };
    }
    const info = await dashboardApi.task(t.id);
    const wanted = (plan.deals || []).length ? plan.deals : info.groups.map((g) => g.deal);
    const groups = info.groups.filter((g) => wanted.includes(g.deal) && g.photos.length).map((g) => ({ deal: g.deal, label: g.label, photos: g.photos.map((_, j) => j) }));
    if (!groups.length) return { ok: false, message: `No photos saved in ${t.name}'s pack: try "contact agents" for photos instead.` };
    const r = await dashboardApi.taskSend(t.id, { message: info.draft, groups });
    stamp(r.message, true);
    return { ok: true, message: r.message };
  }
  stamp(`Needs you: ${plan.why || 'the bot can\'t do this one'}`);
  return { ok: false, manual: true, message: `${t.name}: ${plan.why || "I can't do this one myself."}` };
}
/** Remember what was asked of which agent, so their reply can be matched and passed on. */
function recordAsk(chatId, a) {
  const L = leads[chatId];
  if (!L) return;
  L.agentAsks = [...(L.agentAsks || []), { id: `a${Date.now()}${Math.random().toString(36).slice(2, 5)}`, at: new Date().toISOString(), ...a }].slice(-40);
  saveJson(paths.leads, leads);
}
// ---------- Agents' replies: read Gmail, pass the answers on to the client ----------
const mailbox = createInbox({ getConfig: () => config, log: console });
let inboxRunning = false;
async function checkAgentReplies(reason = 'every 10 minutes') {
  if (inboxRunning || !mailbox.ready() || config.mode === 'off') return { checked: 0, passedOn: [] };
  inboxRunning = true;
  const report = { checked: 0, passedOn: [] };
  try {
    const open = [];
    for (const [chatId, L] of Object.entries(leads)) for (const a of L.agentAsks || []) if (!a.answeredAt && Date.now() - Date.parse(a.at) < 30 * 86_400_000) open.push({ ...a, chatId });
    const state = loadJson(inboxStateFile, {});
    const { emails, lastUid } = await mailbox.fetchNew({ sinceUid: state.lastUid || 0, days: 10 });
    state.lastUid = Math.max(state.lastUid || 0, lastUid);
    saveJson(inboxStateFile, state);
    report.checked = emails.length;
    if (!open.length) return report;
    for (const mail of emails) {
      // Straight replies to our emails first, then let the AI match the rest (e.g. replies to Rightmove enquiries).
      const ids = [mail.inReplyTo, ...mail.references].filter(Boolean);
      let ask = open.find((a) => a.messageId && ids.includes(a.messageId));
      let answer = '';
      const candidates = ask ? [ask] : open.filter((a) => !/no-?reply|newsletter|alerts?@|notifications?@/i.test(mail.from));
      if (!candidates.length) continue;
      const r = await within(60_000, matchAgentReply({ config, mail, asks: candidates }), null);
      if (!r || r.match < 0 || !candidates[r.match]) continue;
      ask = candidates[r.match];
      answer = r.answer;
      if (!answer) continue;
      await passOnAnswer(ask, mail, answer).then(
        (line) => report.passedOn.push(line),
        (err) => tellMe(`⚠️ ${mail.fromName || mail.from} replied about ${ask.address || 'a property'} for ${leads[ask.chatId]?.name}, but I couldn't pass it on: ${err.message}\nThey said: ${clip(answer, 400)}`).catch(() => {}),
      );
      open.splice(open.indexOf(ask), 1);
    }
  } catch (err) {
    activity.log('error', `Reading agents' replies failed: ${err.message}`);
  } finally {
    inboxRunning = false;
  }
  return report;
}
/**
 * Wait (up to 3 minutes) for a site's "confirm your email" message in your Gmail and pull out the
 * confirmation link or code, so the bot can finish creating an account by itself.
 */
async function waitForSiteEmail({ host, since }) {
  if (!mailbox.ready()) return null;
  const word = host.split('.').slice(-2, -1)[0] || host;
  for (let i = 0; i < 18; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    const { emails } = await mailbox.fetchNew({ days: 1, max: 30 }).catch(() => ({ emails: [] }));
    const mail = emails.reverse().find((m) => Date.parse(m.date) >= since - 120_000 && (m.from.includes(word) || new RegExp(word, 'i').test(m.subject)));
    if (!mail) continue;
    const all = [...(mail.links || []), ...(mail.text.match(/https?:\/\/[^\s<>"')\]]+/g) || [])];
    const link = all.find((u) => /(verif|confirm|activat|validat|token|magic|sign-?in)/i.test(u) && !/unsubscribe|privacy|help/i.test(u)) || '';
    const code = (mail.text.match(/\b(?:code|pin|otp)\b[^0-9]{0,40}(\d{4,8})\b/i) || mail.subject.match(/\b(\d{4,8})\b/) || [])[1] || '';
    if (link || code) return { link, code };
  }
  return null;
}
const inboxStateFile = path.join(here, `.inbox-state${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
/** Tell the client what the agent said (in your style; no full address or contacts before their NDA), with any photos. */
async function passOnAnswer(ask, mail, answer) {
  const L = leads[ask.chatId];
  if (!L) throw new Error('they left the pipeline');
  if (channelOf(ask.chatId) === 'whatsapp' && waStatus !== 'ready') throw new Error("WhatsApp isn't connected");
  const history = (await within(15_000, channelHistory(ask.chatId, 20), [])) || [];
  const text = await writeAsOwner({
    config,
    styleGuide: style.guide,
    contactName: L.name,
    history,
    instruction: `You checked with the agent about ${ask.title || ask.address || 'the property'} (deal ${ask.deal}). Pass on what they said: ${answer}. Unless the chat shows they signed the NDA / sourcing agreement, leave out the full address, postcode, agent or landlord names and contact details, and say you'll share those once the agreement is signed. Short, no new promises.${mail.attachments.length ? ' Say the photos/documents they sent follow.' : ''}`,
  });
  if (!text) throw new Error("the AI didn't write the message");
  await sendText(ask.chatId, text);
  let files = 0;
  for (const f of mail.attachments) {
    await sendFileData(ask.chatId, `data:${f.contentType};base64,${f.data}`, '', f.filename, { deal: ask.deal }).then(() => files++, () => {});
  }
  const a = (L.agentAsks || []).find((x) => x.id === ask.id);
  if (a) Object.assign(a, { answeredAt: new Date().toISOString(), answer });
  saveJson(paths.leads, leads);
  noteOnTask(ask.chatId, ask.deal, `Agent replied ${new Date().toLocaleDateString('en-GB')}: ${clip(answer, 200)} (passed on to ${L.name})`);
  // The task is done once every deal it asked about has an answer.
  const t = tasks.find((x) => x.chatId === ask.chatId && x.status === 'open' && x.waitingOnAgents);
  if (t && Object.keys(t.contacted || {}).every((n) => (L.agentAsks || []).some((x) => String(x.deal) === String(n) && x.answeredAt))) {
    Object.assign(t, { status: 'done', doneAt: new Date().toISOString() });
    saveTasks();
  }
  const line = `${L.name}: ${mail.fromName || mail.from} answered about deal ${ask.deal} → passed on${files ? ` with ${files} file${files === 1 ? '' : 's'}` : ''}`;
  activity.log('client', `📬 ${line}`, { chatId: ask.chatId });
  await tellMe(`📬 *${mail.fromName || mail.from}* replied about ${ask.address || ask.title || `deal ${ask.deal}`} for *${L.name}*:\n${clip(answer, 500)}\n\nI've passed it on to ${L.name}${files ? ` with ${files} file${files === 1 ? '' : 's'}` : ''}.`).catch(() => {});
  return line;
}
setInterval(() => checkAgentReplies().catch(() => {}), (config.email?.checkMinutes ?? 10) * 60_000).unref();
setTimeout(() => checkAgentReplies('start').catch(() => {}), 6 * 60_000).unref();
function noteOnTask(chatId, n, line) {
  const t = tasks.find((x) => x.chatId === chatId && x.kind === 'agents' && x.status === 'open');
  if (!t) return;
  t.notes = { ...(t.notes || {}), [n]: `${t.notes?.[n] ? t.notes[n] + '\n' : ''}${line}` };
  saveTasks();
}
async function sendAgentEmail(chatId, m) {
  const messageId = await email.send({ to: m.to, subject: m.subject, text: m.body });
  recordAsk(chatId, { via: 'email', to: m.to, agent: m.agent, deal: m.deal, address: m.address, title: m.title || '', question: m.question || m.subject, messageId });
  activity.log('client', `✉️ Emailed ${m.agent || m.to} about deal ${m.deal} (${m.address}) for ${leads[chatId]?.name || ''}: "${clip(m.subject, 80)}"`, { chatId });
  const t = tasks.find((x) => x.chatId === chatId && x.kind === 'agents' && x.status === 'open');
  if (t) {
    t.notes = { ...(t.notes || {}), [m.deal]: `${t.notes?.[m.deal] ? t.notes[m.deal] + '\n' : ''}Emailed ${m.to} on ${new Date().toLocaleDateString('en-GB')}` };
    saveTasks();
  }
}
const AGENT_QUESTIONS = ['Floorplan', 'Size of every bedroom in m² (HMO minimums: single 6.51 m², double 10.22 m²)', 'Living / kitchen size', 'HMO licence (and for how many)', 'Still available, and from when', 'Will the landlord allow rent-to-rent / a company let?'];

/** Send a file of any kind (photo, PDF floorplan…) to a client. */
async function sendFileData(chatId, dataUrl, caption = '', filename = 'file', meta = {}) {
  const m = String(dataUrl).match(/^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/);
  if (!m) throw new Error('not a file');
  if (m[1].startsWith('image/')) return sendImage(chatId, dataUrl, caption, 'photo', meta);
  if (channelOf(chatId) === 'linkedin') {
    const file = path.join(uploadsDir, `${Date.now()}-${filename.replace(/[^\w.-]+/g, '_')}`);
    fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
    return linkedin.chat(chatId).sendFile(file);
  }
  botMedia.add(chatId);
  return recordSent(chatId, await client.sendMessage(chatId, new MessageMedia(m[1], m[2], filename), { sendMediaAsDocument: true, ...(caption ? { caption } : {}) }), 'file', meta);
}

/** The bot told a client something will be done: make it your task (once), so the promise is kept. */
async function ownerTask(chatId, person, task) {
  const key = `task:${chatId}`;
  const t = String(task).trim();
  const prev = handled[key];
  if (!t || (prev && Date.now() - prev.at < 3 * 86_400_000 && normText(prev.t).slice(0, 40) === normText(t).slice(0, 40))) return;
  handled[key] = { t, at: Date.now() };
  saveJson(paths.handled, handled);
  const tk = addTask(chatId, person.name, t);
  activity.log('client', `📝 To do for ${person.name}: ${t}`, { chatId });
  let details = '';
  if (tk.kind === 'agents') {
    const ag = await packAgents(chatId).catch(() => []);
    details = ag.length ? `\n\n*Who to call:*\n${ag.map((a) => `Deal ${a.deal} · ${a.address || a.area}: ${a.agent || 'agent unknown'}${a.phone ? ` · ${a.phone}` : ''}${a.email ? ` · ${a.email}` : ''}`).join('\n')}\n\n*Ask for:* ${AGENT_QUESTIONS.join('; ')}` : '';
  }
  await alert(chatId, person.name, `📝 *To do for ${person.name}:* ${t}${details}\n\n_It's in *Your tasks* on the dashboard${tk.kind === 'photos' ? ', with their property photos ready to label and send' : tk.kind === 'agents' ? ', with each agent\'s details, what to ask, and space for their floorplans to send on' : ''}._`);
  await homebase.addTodo(`${person.name}: ${t}`).catch(() => {});
}

/** Never say the same sentence twice in a chat ("happy to do a call tomorrow, I'll confirm the time shortly"…). */
function withoutRepeats(messages, recent) {
  const key = (t) => normText(t).replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  const said = new Set(recent.filter((m) => m.fromMe).slice(-15).flatMap((m) => String(m.body || '').split(/(?<=[.!?🙏])\s+|\n+/)).map(key).filter((k) => k.length > 20));
  return messages
    .map((msg) => String(msg).split(/(?<=[.!?🙏])\s+|\n+/).filter((sent) => !said.has(key(sent))).join(' ').replace(/\s+([.,!?])/g, '$1').trim())
    .filter((m) => m.length > 1);
}

/** What really happened in a chat since `started`: the words sent, or why nothing was sent. */
async function replyOutcome(chatId, person, started) {
  const chat = await getChat(chatId).catch(() => null);
  const after = chat ? await within(20_000, chat.fetchMessages({ limit: 6 }), []) : [];
  const mine = after.filter((m) => m.fromMe && m.timestamp * 1000 >= started - 2000 && !String(m.body || '').startsWith(BOT_TAG));
  if (mine.length) return { sent: true, text: `✓ ${person.name}: "${clip(mine.map((m) => m.body || '[file]').join(' / '), 140)}"${person.writtenBy ? ` (written by ${person.writtenBy})` : ''}` };
  return { sent: false, text: `✗ ${person.name}: ${person.outcome || 'nothing was sent (see the Activity log)'}` };
}
// A group of replies you asked for (Run messages, "respond to everyone"): when all are done, you get what was actually sent.
const replyBatches = new Map();
function batchDone(id, line) {
  const b = replyBatches.get(id);
  if (!b) return;
  b.lines.push(line);
  if (b.lines.length < b.total) return;
  replyBatches.delete(id);
  const sent = b.lines.filter((l) => l.startsWith('✓')).length;
  const note = `${b.title}: replied to ${sent} of ${b.total}.\n${b.lines.join('\n')}`;
  logChat('bot', note, 'dashboard');
  tellMe(note).catch(() => {});
}

function scheduleReply(chatId, entry) {
  clearTimeout(pending.get(chatId));
  schedule[chatId] = entry;
  saveJson(paths.schedule, schedule);
  pending.set(
    chatId,
    setTimeout(async () => {
      pending.delete(chatId);
      delete schedule[chatId];
      saveJson(paths.schedule, schedule);
      if (replying.has(chatId)) return scheduleReply(chatId, { ...entry, dueAt: Date.now() + 20_000 });
      replying.add(chatId);
      const before = handled[chatId];
      const person = { name: entry.name, number: entry.number, isNew: entry.isNew, approvalOnly: entry.approvalOnly, ownerAsked: !!entry.ownerAsked, channel: channelOf(chatId) };
      const started = Date.now();
      try {
        const chat = await getChat(chatId);
        await handleChat(chat, person);
        replyProblems.delete(chatId);
        if (entry.batch) batchDone(entry.batch, (await replyOutcome(chatId, person, started).catch(() => ({ text: `? ${entry.name}` }))).text);
      } catch (err) {
        if (entry.batch && (entry.tries || 0) >= 1) batchDone(entry.batch, `✗ ${entry.name}: ${err.message} (still retrying)`);
        if (entry.batch && (entry.tries || 0) >= 1) entry = { ...entry, batch: null };
        replyProblems.set(chatId, { name: entry.name, error: err.message, at: new Date().toISOString() });
        // A dead OpenAI key stops every reply: tell you straight away (once an hour), not chat by chat.
        if (/the AI didn't answer/i.test(err.message) && Date.now() - keyAlertAt > 3_600_000) {
          keyAlertAt = Date.now();
          await tellMe(`⚠️ *The AI isn't answering* (${err.message.replace(/^the AI didn't answer: /, '').slice(0, 200)}), so replies are waiting. They go out by themselves once it works again. Run Diagnostics on the dashboard shows what's wrong.`).catch(() => {});
          activity.log('error', `The AI isn't answering: replies are waiting (${err.message})`);
        }
        // Something went wrong (WhatsApp hiccup, OpenAI down…): never leave them unanswered.
        // Un-mark the message and try again in a couple of minutes; after a few goes, tell you.
        console.error('Error replying:', err);
        handled[chatId] = before;
        saveJson(paths.handled, handled);
        const tries = /24 hours/.test(err.message) ? 99 : (entry.tries || 0) + 1;
        if (tries <= 4) {
          activity.log('error', `Couldn't answer ${entry.name} (${err.message}); trying again in ${tries * 2} min`, { chatId });
          scheduleReply(chatId, { ...entry, tries, dueAt: Date.now() + tries * 120_000 });
        } else {
          await alert(chatId, entry.name, `⚠️ I couldn't answer *${entry.name}* after several tries (${err.message}). Please reply to them yourself.`).catch(() => {});
        }
      } finally {
        replying.delete(chatId);
      }
    }, Math.max(entry.dueAt - Date.now(), 5_000)),
  );
}

async function handleChat(chat, person) {
  const chatId = chat.id._serialized;
  adoptLead(chatId, person.number);
  if (await isSkipped(chat)) {
    person.outcome = 'they are labelled Skip in WhatsApp Business, so the bot never replies to them';
    console.log(`${person.name}: labelled Skip, ignoring`);
    if (!handled[`skiplog:${chatId}`]) {
      handled[`skiplog:${chatId}`] = true;
      saveJson(paths.handled, handled);
      activity.log('system', `${person.name} is labelled Skip in WhatsApp Business, so the bot ignores them`, { chatId });
    }
    return;
  }
  const decision = decide({
    config,
    person,
    isGroup: chat.isGroup,
    youRepliedAt: youLastTexted(chatId),
    repliesLastHour: (replyLog.get(chatId) ?? []).filter((t) => Date.now() - t < 3_600_000).length,
    oldestReplyInHour: (replyLog.get(chatId) ?? []).find((t) => Date.now() - t < 3_600_000),
  });
  // You asked for this chat to be answered: answer it now, whatever the usual rules say.
  if (person.forced || (person.ownerAsked && decision.action !== 'ignore')) Object.assign(decision, { action: 'ai', reason: 'you asked' });
  // Not now (you're texting them, reply limit, quiet hours): try again later instead of going quiet.
  if (decision.action === 'wait') {
    console.log(`${person.name}: waiting (${decision.reason}) until ${decision.until.toLocaleTimeString('en-GB')}`);
    if (!handled[`waitlog:${chatId}`] || Date.now() - handled[`waitlog:${chatId}`] > 30 * 60_000) {
      handled[`waitlog:${chatId}`] = Date.now();
      activity.log('system', `${person.name}: waiting (${decision.reason}), carries on at ${decision.until.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`, { chatId });
    }
    scheduleReply(chatId, { ...person, dueAt: +decision.until });
    return;
  }

  const recent = await chat.fetchMessages({ limit: 25 });
  const theirNew = [];
  // Their messages since your last reply (call logs and WhatsApp notices don't count).
  for (let i = recent.length - 1; i >= 0 && !recent[i].fromMe; i--) if (PERSON_TYPES.has(recent[i].type)) theirNew.unshift(describe(recent[i]));
  const latest = theirNew.join('\n') || '(no new text)';
  console.log(`${person.name}: ${clip(latest, 80)}  →  ${decision.action} (${decision.reason})`);

  // With approval on, anyone who isn't a new deal-sourcing number gets a draft for you to approve,
  // whatever else is going on in the chat (nothing is sent without you, so it's always safe).
  // Chats labelled "Deal Pro prospect": the bot works on getting them onto Deal Pro, and handles
  // them itself unless prospects.auto is false.
  // A Deal Pro prospect: labelled as one on WhatsApp, already tracked as one, or (LinkedIn has no labels)
  // a chat where you sent them your Deal Pro opener. Clients you've sent deal packs to never count.
  const prospect = (await isProspect(chat)) || !!leads[chatId]?.dealProReferral || (!(leads[chatId]?.packs || []).length && (!!prospects[chatId] || recent.some((m) => m.fromMe && DEAL_PRO_OPENER.test(m.body || ''))));
  const prospectAuto = prospect && config.prospects?.auto !== false;
  const allAuto = channelOf(chatId) === 'linkedin' ? config.linkedin?.replyToEveryone === true : everyoneAuto();
  const approvalOnly = !person.forced && !person.ownerAsked && config.approval?.enabled && (person.approvalOnly || !(allAuto || leads[chatId]?.auto || handled[`auto:${chatId}`] || person.isNew || prospectAuto));
  if (approvalOnly && theirNew.length && !chat.isGroup && !inList(person, config.blockList) && !inList(person, config.excludeList)) decision.action = 'ai';
  if (!theirNew.length) person.outcome = 'the last message in that chat is already yours, so there was nothing to answer';
  if (decision.action === 'ignore' || !theirNew.length) return;
  // Each incoming message is answered (or drafted) once, even if the bot restarts.
  const lastIn = [...recent].reverse().find((m) => !m.fromMe);
  const lastInId = lastIn?.id?._serialized;
  if (lastInId && handled[chatId] === lastInId) {
    console.log(`${person.name}: already handled, skipping`);
    return;
  }
  if (decision.action === 'forward') {
    person.outcome = `${decision.reason}, so it was sent to you instead`;
    // Sent to you, but NOT marked as answered: when the reason goes away (you resume the bot,
    // include them again, or answer the hold) the missed-message check answers it.
    if (lastInId && handled[`fwd:${chatId}`] === lastInId) return; // already told you about this one
    if (lastInId) {
      handled[`fwd:${chatId}`] = lastInId;
      saveJson(paths.handled, handled);
    }
    if (config.notifyMe !== false) await alert(chatId, person.name, `*${person.name}*: ${clip(latest)}\n_(${decision.reason})_`, await chatPicture(person, recent, decision.reason));
    return;
  }
  if (lastInId) {
    handled[chatId] = lastInId;
    saveJson(paths.handled, handled);
  }

  // Let the AI reply as you, or hold.
  const history = recent.map((m) => ({ fromMe: m.fromMe, text: describe(m) })).filter((m) => !m.text.startsWith(BOT_TAG));

  // Voice notes: the bot can't listen, so it waits for you to say what it says (swipe-reply to the alert).
  {
    const since = recent.length - [...recent].reverse().findIndex((m) => m.fromMe);
    const fresh = recent.slice(since > recent.length ? 0 : since).filter((m) => !m.fromMe && ['ptt', 'audio'].includes(m.type) && handled[`vn:${m.id?._serialized}`] === undefined);
    if (fresh.length) {
      const lastVn = fresh.at(-1).id?._serialized;
      person.outcome = 'they sent a voice note: tell me what it says (swipe-reply to the alert) and I will answer';
      handled[chatId] = null; // answered properly once you say what it says
      saveJson(paths.handled, handled);
      if (handled[`vnask:${chatId}`] !== lastVn) {
        handled[`vnask:${chatId}`] = lastVn;
        saveJson(paths.handled, handled);
        waitingOnYou.set(chatId, Date.now());
        waitingReason.set(chatId, 'voice note: tell me what it says');
        const textToo = theirNew.filter((t) => !/^\[sent (a voice note|audio)/.test(t));
        activity.log('client', `🎤 ${person.name} sent a voice note: waiting for you to say what it says`, { chatId });
        await alert(chatId, person.name, `🎤 *${person.name} sent ${fresh.length > 1 ? `${fresh.length} voice notes` : 'a voice note'}*${textToo.length ? `\nAlso wrote: "${clip(textToo.join(' / '), 200)}"` : ''}\n\nListen to it, then *swipe-reply to this* with what it says (e.g. "asking if the Coventry one is still available") and I'll answer them. I won't reply until you do.`, null, { voiceNote: fresh.map((m) => m.id?._serialized) });
      }
      return;
    }
  }

  // Only deal sourcing and Deal Pro: anything else (friends, family, other business) is left for you.
  const known = leads[chatId] || prospect || handled[`topic:${chatId}`] === 'yes' || network.get(chatId);
  if (!known && !person.forced && config.onlyDealChats !== false) {
    const relevant = await isAboutDeals({ config, history }).catch(() => true);
    if (!relevant) {
      person.outcome = "it isn't about deal sourcing or Deal Pro, so it was left for you (say \"respond to\" them by name to answer anyway)";
      handled[`topic:${chatId}`] = 'no';
      saveJson(paths.handled, handled);
      if (handled[`topiclog:${chatId}`] !== lastInId) {
        handled[`topiclog:${chatId}`] = lastInId;
        activity.log('system', `${person.name}: not about deal sourcing or Deal Pro, so the bot left it for you`, { chatId });
      }
      return;
    }
    handled[`topic:${chatId}`] = 'yes';
    saveJson(paths.handled, handled);
  }
  let result;
  try {
    result = await replyAsOwner({
      config,
      styleGuide: style.guide,
      contactName: person.name,
      contactExamples: style.chats[chatId]?.samples?.slice(-10) ?? [],
      generalExamples: sample(style.general ?? [], 12),
      history,
      dealContext: dealContext(chatId),
      dealProProspect: prospect,
      channel: channelOf(chatId),
      memory: memory.forReply(chatId) + newClientRule(chatId, recent) + (dealProMentioned(chatId, recent) && !prospect ? `\n\nYou have ALREADY told them about Deal Pro. Do NOT mention Deal Pro or usedealpro.com again unless they ask about it.` : ''),
    });
  } catch (err) {
    console.error('AI request failed:', err.message);
    throw new Error(`the AI didn't answer: ${err.message}`); // retried shortly (see scheduleReply)
  }
  person.writtenBy = aiUsage.lastBy; // which AI wrote this reply (shown in the Activity log and the chat)
  await contractCheck(chatId, person, result, recent, lastInId).catch((err) => console.error('Contract check failed:', err.message));
  await bookingFromChat(chatId, person, result).catch((err) => console.error('Schedule check failed:', err.message));

  await trackLead(chatId, person, result?.lead, recent).catch((err) => console.error('Could not post lead:', err.message));
  // You asked for a reply: always send one (never "hold on" or just an alert).
  if ((person.forced || person.ownerAsked) && result && (result.action !== 'reply' || !result.messages?.length)) {
    let words = result.messages?.length ? result.messages : result.suggestedReply ? [result.suggestedReply] : [];
    if (!words.length) {
      const w = await writeAsOwner({ config, styleGuide: style.guide, contactName: person.name, history, instruction: 'Reply to their latest message(s): answer what they asked or said, short and natural. Never agree a price, fee or terms.' }).catch(() => null);
      if (w) words = [w];
    }
    if (words.length) result = { ...result, action: 'reply', messages: words };
  }
  if (leads[chatId] && leads[chatId].savedContact === undefined) {
    leads[chatId].savedContact = !person.isNew; // their deal packs wait for your approval
    saveJson(paths.leads, leads);
  }
  await trackNetwork(chatId, person, result, recent).catch((err) => console.error('Could not update the network:', err.message));
  if (prospect) await trackProspect(chatId, person, result?.dealProInterest);
  if (result?.messages?.length) result = { ...result, messages: withoutReviewLink(result.messages, chatId, recent, prospect) };
  if (prospect) await trackTrial(chatId, person, result).catch((err) => console.error('Free-week trial tracking failed:', err.message));

  // Someone wants a call: you confirm every call yourself, then it goes in the CRM. Only once per request:
  // a call already asked for (same day/time) is not acknowledged again, so they get a normal reply instead.
  const callKey = result?.callRequest?.wants ? `${result.callRequest.date || ''}|${result.callRequest.time || ''}|${(result.callRequest.when || '').toLowerCase().replace(/\W+/g, '')}` : '';
  const prevCall = handled[`callreq:${chatId}`];
  // Only a call asked for in THEIR new message counts (not one the AI spots further up the chat).
  const askedNow = /\b(call|phone|ring|speak|talk|zoom|teams|meet(ing)?|facetime)\b/i.test(latest);
  const repeatCall = !askedNow || callKey && prevCall && Date.now() - prevCall.at < 7 * 86_400_000 && (prevCall.key === callKey || (!result.callRequest.date && !result.callRequest.time));
  if (result?.callRequest?.wants && !repeatCall && config.calls?.enabled !== false) {
    handled[`callreq:${chatId}`] = { key: callKey, at: Date.now() };
    saveJson(paths.handled, handled);
    const c = result.callRequest;
    const call = { when: c.when, date: /^\d{4}-\d{2}-\d{2}$/.test(c.date) ? c.date : '', time: /^\d{2}:\d{2}$/.test(c.time) ? c.time : '', minutes: c.minutes || 30 };
    activity.log('client', `📞 ${person.name} wants a call${call.date ? `: ${callLabel(call)}` : ''} — waiting for you to confirm`, { chatId });
    await askApproval(chatId, person, result.action === 'reply' ? result : { ...result, action: 'reply', messages: result.messages?.length ? result.messages : [] }, recent, latest, '', { call });
    // They still get an answer straight away: anything else they asked, and that you'll confirm the time.
    const history = recent.map((m) => ({ fromMe: m.fromMe, text: describe(m) })).filter((m) => !m.text.startsWith(BOT_TAG));
    const ack = await writeAsOwner({ config, styleGuide: style.guide, contactName: person.name, history, instruction: `They want a call${call.when ? ` (${call.when})` : ''}. Say yes, happy to, and that you'll confirm the exact time shortly${call.when ? '' : ' (ask what day and time suit them)'}. Don't confirm a time yet. Also answer anything else in their latest message. Short.` }).catch(() => null);
    if (result?.ownerTask) await ownerTask(chatId, person, result.ownerTask).catch(() => {});
    const fresh = ack ? withoutRepeats([ack], recent)[0] : '';
    if (fresh) {
      if (await botSend(chat, tidyEmoji([fresh], recent.filter((m) => m.fromMe).slice(-8).map((m) => m.body || ''))[0] || fresh, { readMs: 2500 })) countReply(chatId);
    }
    await brokerStep(chat, person, result, recent);
    return;
  }

  if (result?.action === 'none' && !person.forced && !person.ownerAsked) {
    person.outcome = 'their last message only acknowledged things, so no reply was needed';
    console.log(`${person.name}: no reply needed`);
    return;
  }
  if (result?.ownerTask) await ownerTask(chatId, person, result.ownerTask).catch(() => {});
  if (result?.action === 'notify' && approvalOnly) {
    return askApproval(chatId, person, result.suggestedReply ? { ...result, action: 'reply', messages: [result.suggestedReply] } : result, recent, latest, `${result.topic}: ${result.about}`);
  }
  if (result?.action === 'notify') {
    // A topic you always answer yourself (e.g. joint ventures, Qp Digital): no reply, just tell you.
    person.outcome = `it's about ${result.topic || 'something you answer yourself'}, so it was sent to you`;
    if (lastInId) handled[`notify:${chatId}`] = lastInId;
    const topic = (config.notifyTopics ?? []).find((t) => t.name.toLowerCase() === (result.topic || '').toLowerCase());
    waitingOnYou.set(chatId, Date.now());
    const about = result.about || topic?.name || 'their message';
    waitingReason.set(chatId, `${topic?.name ? topic.name + ': ' : ''}${about}`);
    const suggestion = topic?.suggestReply && result.suggestedReply ? `\n\n💬 *You could say:*\n${result.suggestedReply}` : '';
    const picture = await chatPicture(person, recent, `${topic?.name ?? 'Needs you'} · not replied`);
    await alert(chatId, person.name, `🔔 *${topic?.name ?? 'Needs you'}* — you have to respond to *${person.name}* about ${about}.\n\n"${clip(latest, 300)}"${suggestion}`, picture);
    await homebase.addTodo(`Respond to ${person.name} about ${about}`);
    remindLater(chatId, person.name, about);
    return;
  }

  if (config.approval?.enabled) {
    // Only deal sourcing chats with new numbers run by themselves; everything else waits for you.
    const auto = person.forced || person.ownerAsked || (!person.approvalOnly && (allAuto || leads[chatId]?.auto || handled[`auto:${chatId}`] || prospectAuto || (person.isNew && result?.isDealSourcing)));
    if (!auto) {
      person.outcome = 'a draft is waiting for your approval on the Overview';
      await askApproval(chatId, person, result, recent, latest);
      // Their criteria still go to Claude: the deal pack then waits for your approval too.
      await brokerStep(chat, person, result, recent);
      return;
    }
    if (leads[chatId] && !leads[chatId].auto) {
      leads[chatId].auto = true;
      saveJson(paths.leads, leads);
    }
  }

  if (!result || result.action === 'hold' || !result.messages?.length) {
    const reason = result?.reason || 'needs you';
    person.outcome = `the bot said "hold on" and asked you: ${reason}`;
    const heldBefore = handled[`holdq:${chatId}`];
    handled[`holdq:${chatId}`] = { q: heldBefore ? `${heldBefore.q} / ${latest}` : latest, at: heldBefore?.at || Date.now() };
    saveJson(paths.handled, handled);
    // Already told them "hold on" and you haven't answered yet: don't say it again, just remind you.
    if (heldBefore) {
      waitingOnYou.set(chatId, Date.now());
      activity.log('client', `${person.name} is chasing ("${clip(latest, 80)}"): still waiting for you, so the bot didn't say "hold on" again`, { chatId });
      await alert(chatId, person.name, `⏰ *${person.name} is chasing*: ${clip(latest)}\n\nStill waiting for you on: ${clip(heldBefore.q, 200)}\n_(I haven't said "hold on" again. Reply to them yourself, or swipe-reply here with what to say. I'll remember your answer for next time.)_`);
      return;
    }
    if (!isWaitingOnYou(chatId)) {
      // A short "I'll get back to you" in your style, written by the AI (never a fixed phrase).
      const hold = await writeAsOwner({ config, styleGuide: style.guide, contactName: person.name, history, instruction: "You need to check something before answering properly. Say you'll get back to them shortly, in a few words, in a way that fits what they said. Don't answer the question itself." }).catch(() => null);
      // Written by the AI only: if it can't answer, nothing is sent (you still get the alert below).
      if (hold) await botSend(chat, hold, { writtenBy: aiUsage.lastBy });
      person.holdText = hold || '';
    }
    waitingOnYou.set(chatId, Date.now());
    waitingReason.set(chatId, reason);
    const picture = await chatPicture(person, recent, 'Bot said "hold on"');
    await alert(chatId, person.name, `⏸ *${person.name}*: ${clip(latest)}\n\n*Needs you:* ${reason}\n${person.holdText ? `(I told them "${person.holdText}")` : "(I haven't replied to them: the AI wasn't available)"}`, picture);
    await homebase.addTodo(`Reply to ${person.name}: ${reason}`);
    remindLater(chatId, person.name, reason);
    await brokerStep(chat, person, result, recent);
    return;
  }

  // Emojis like a person: not the same one every message, and not on every message.
  const myRecent = recent.filter((m) => m.fromMe).slice(-8).map((m) => m.body || '');
  const toSend = humanise(withoutRepeats(withoutRepeatDealPro(tidyEmoji(result.messages, myRecent), chatId, recent, latest, prospect), recent));
  if (!toSend.length) return;
  const since = Date.now();
  const readMs = Math.min(1200 + latest.length * 25, 6000) * (0.8 + Math.random() * 0.4); // reading their message first
  let sentAny = false;
  for (const [i, text] of toSend.entries()) {
    if (i > 0) await sleep(rand([0.4, 1.5]));
    const ok = await botSend(chat, text, { readMs: i === 0 ? readMs : 0, since, writtenBy: person.writtenBy });
    if (!ok && (youRepliedAt.get(chatId)?.getTime() || 0) > since) {
      // You took over mid-answer: let the "you're texting" pause handle it from here.
      person.outcome = 'you started typing in that chat, so the bot stopped and left it to you';
      handled[chatId] = null;
      saveJson(paths.handled, handled);
      return;
    }
    sentAny ||= ok;
  }
  if (!sentAny) return;
  // Every few messages, refresh what the bot knows about this person (cheap, in the background).
  handled[`seen:${chatId}`] = (handled[`seen:${chatId}`] || 0) + theirNew.length;
  if (handled[`seen:${chatId}`] >= 6) {
    handled[`seen:${chatId}`] = 0;
    readPerson({ config, contactName: person.name, history }).then((r) => r?.summary && memory.setSummary(chatId, person.name, r.summary)).catch(() => {});
  }
  // Any older draft for this chat is now out of date: close it, so it can't be approved and sent twice.
  let closed = false;
  for (const t of alertsByNo.values()) if (t.chatId === chatId && t.draft && !t.handled && !t.call) Object.assign(t, { handled: true, superseded: true }), (closed = true);
  if (closed) saveAlerts();
  if (lastInId) {
    handled[`sent:${chatId}`] = lastInId; // a reply really went out to this message
    saveJson(paths.handled, handled);
  }
  countReply(chatId);
  // Once the bot is handling a conversation by itself, it keeps doing so (no going quiet mid-chat).
  if (config.approval?.enabled && !handled[`auto:${chatId}`]) {
    handled[`auto:${chatId}`] = true;
    saveJson(paths.handled, handled);
  }
  if (config.notifyMe !== false && config.reportReplies) {
    await tellMe(`*${person.name}*: ${clip(latest, 150)}\n↳ ${toSend.join(' / ')}`);
  }
  await brokerStep(chat, person, result, recent);
}

/**
 * Anything typed in Qp Homebase (or your own chat). Swipe-replying to a draft with ✅ or your own
 * words still sends it straight away. Everything else is plain English, understood by OpenAI:
 * "pause", "reply to everyone you missed", "send Elena's draft", "who's waiting on me?"…
 * The old !commands still work (several in one message too).
 */
async function onControl(msg) {
  const body = (msg.body || '').trim();
  if (!body || body.startsWith(BOT_TAG)) return;
  let quotedText = '';
  if (msg.hasQuotedMsg) {
    const quoted = await msg.getQuotedMessage().catch(() => null);
    const target = alerts.get(quoted?.id?._serialized);
    // A straight answer to an alert or draft: ✅, or the words to send.
    if (target && !target.handled && (target.voiceNote || APPROVE.test(body) || !looksLikeInstruction(body))) return answer(target, body);
    quotedText = target ? `[alert ${target.n} about ${target.name}] ${clip(quoted.body || '', 800)}` : clip(quoted?.body || '', 800);
  }
  const cmds = body.match(/![a-z]+(?:[^!]*)/gi);
  if (cmds && body.startsWith('!')) {
    for (const c of cmds) await handleCommand(c.replace(/\s+(and|then|&)\s*$/i, '').trim());
    return;
  }
  return assistant(body, quotedText);
}

/** "Don't send that, send them X instead" is an instruction for the bot, not words to send. */
const looksLikeInstruction = (t) => /^(don'?t|do not|skip|ignore|pause|stop|resume|tell (him|her|them)|ask (him|her|them)|say|send (him|her|them)|reply|wait|hold|book|cancel|leave it|change)\b/i.test(t.trim());

/** What the plain-English assistant knows about right now. */
function assistantState() {
  const open = [...alertsByNo.values()].filter((t) => !t.handled).slice(-25);
  const pipeline = Object.entries(leads).slice(-40);
  return [
    `Bot mode: ${config.mode === 'off' ? 'PAUSED' : 'on (auto)'}. Excluded: ${config.excludeList?.join(', ') || 'nobody'}. Blocked: ${config.blockList?.join(', ') || 'nobody'}.`,
    `WhatsApp: ${waStatus}. LinkedIn: ${linkedin.status().state}. Owner name: ${config.ownerName}.`,
    `Open alerts and drafts (n · person · what):\n${open.map((t) => `${t.n} · ${t.name} · ${t.draft ? `DRAFT "${clip(t.draft.join(' / '), 160)}" for "${clip(t.latest || '', 120)}"` : clip((t.body || '').replace(/\n+/g, ' '), 200)}`).join('\n') || 'none'}`,
    `Waiting on the owner (bot said hold on): ${[...waitingOnYou.keys()].filter(isWaitingOnYou).map((id) => leads[id]?.name || id).join(', ') || 'nobody'}`,
    `Pipeline (name · stage · criteria · packs sent):\n${pipeline.map(([id, L]) => `${L.name} · ${L.stage} · ${short(L.details || {})} · ${(L.packs || []).length} pack(s)${id.startsWith('li:') ? ' · LinkedIn' : ''}`).join('\n') || 'empty'}`,
    `Replies queued: ${Object.values(schedule).map((e) => `${e.name} at ${new Date(e.dueAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`).join(', ') || 'none'}`,
    `Recent activity:\n${activity.list(25).map((a) => `${new Date(a.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} ${a.text}`).join('\n')}`,
  ].join('\n\n');
}

/** Find a chat by a name or number the owner typed. */
async function findChat(who) {
  const w = String(who || '').trim().toLowerCase();
  const d = numDigits(w);
  if (!w) return null;
  const lead = Object.entries(leads).find(([id, L]) => (d.length >= 8 && (numDigits(L.number) === d || numDigits(id) === d)) || L.name?.toLowerCase() === w) || Object.entries(leads).find(([, L]) => L.name?.toLowerCase().includes(w));
  if (lead) return { chatId: lead[0], name: lead[1].name };
  // LinkedIn conversations too, so "respond to Junior" works for LinkedIn as well as WhatsApp.
  const li = linkedin.known();
  const lc = li.find(([, n]) => n?.toLowerCase() === w) || (w.length >= 3 ? li.find(([, n]) => n?.toLowerCase().includes(w)) : null);
  if (lc) return { chatId: lc[0], name: lc[1] };
  if (waStatus !== 'ready') return null;
  const chats = await client.getChats().catch(() => []);
  const c = chats.find((x) => !x.isGroup && ((d.length >= 8 && numDigits(x.id._serialized).endsWith(d.slice(-10))) || (x.name || '').toLowerCase() === w)) || chats.find((x) => !x.isGroup && (x.name || '').toLowerCase().includes(w));
  if (c) return { chatId: c.id._serialized, name: c.name };
  if (d.length >= 10) return { chatId: `${d.replace(/^0/, '44')}@c.us`, name: who };
  return null;
}

// ---------- talking to the bot (Qp Homebase and the dashboard's chat) ----------
const chatLogFile = path.join(here, `assistant${paths.profile === 'default' ? '' : `.${paths.profile}`}.json`);
const chatLog = loadJson(chatLogFile, []); // [{ at, who: 'you' | 'bot', text, via }]
const uploadsDir = path.join(here, 'chat-uploads'); // photos you attach in the chat
fs.mkdirSync(uploadsDir, { recursive: true });
function logChat(who, text, via, photos = []) {
  chatLog.push({ at: new Date().toISOString(), who, text: String(text).slice(0, 4000), via, ...(photos.length ? { photos } : {}) });
  if (chatLog.length > 200) chatLog.splice(0, chatLog.length - 200);
  saveJson(chatLogFile, chatLog);
}

/** A short status the bot can give without OpenAI. */
function statusText() {
  const open = [...alertsByNo.values()].filter((t) => !t.handled);
  const drafts = open.filter((t) => t.draft);
  const other = open.filter((t) => !t.draft);
  const stages = Object.values(leads).reduce((m, L) => ((m[L.stage || 'new'] = (m[L.stage || 'new'] || 0) + 1), m), {});
  return [
    `Bot: ${config.mode === 'off' ? '⏸ paused' : '▶️ on'} · WhatsApp: ${waStatus === 'ready' ? 'connected' : waStatus}${linkedin.status().enabled ? ` · LinkedIn: ${linkedin.status().state}` : ''}`,
    drafts.length ? `Drafts waiting for you: ${drafts.map((t) => `#${t.n} ${t.name}`).join(', ')}` : 'No drafts waiting.',
    other.length ? `Needs you: ${[...new Map(other.map((t) => [t.chatId, t])).values()].map((t) => `#${t.n} ${t.name}`).join(', ')}` : 'Nothing else needs you.',
    `Pipeline: ${Object.entries(stages).map(([k, v]) => `${v} ${{ new: 'getting criteria', searching: 'searching', sent: 'pack sent', nodeals: 'no deals yet', ready: 'want to proceed', agreement: 'subject to agreement' }[k] || k}`).join(', ') || 'empty'}`,
    `Replies queued: ${Object.keys(schedule).length}`,
  ].join('\n');
}

/**
 * The basics, understood without OpenAI (so they work even if the key or OpenAI is down).
 * Returns { actions, reply } or null.
 */
function localIntent(raw) {
  const t = raw.trim().toLowerCase().replace(/[!?.]+$/, '');
  const act = (type, extra = {}) => ({ type, n: 0, person: '', text: '', exact: false, ...extra });
  let m;
  if (/^(pause|stop|stop replying|pause the bot|turn off|off)$/.test(t)) return { actions: [act('pause')], reply: '⏸ Paused. Nothing goes out automatically until you say "resume".' };
  if (/^(resume|unpause|back on|start|start replying|turn on|on|carry on)$/.test(t)) return { actions: [act('resume')], reply: '▶️ Back on, and catching up on anything missed.' };
  if (/^(run messages|catch ?up|reply to (everyone|everything)( you missed)?|missed messages|check messages)$/.test(t)) return { actions: [act('catch_up')], reply: '' };
  if (/^(do (the|my|all the) tasks|go through (my |the )?(previous |old |past )?(chats|clients|client chats)|chase (the |all the )?agents|send (out )?(the )?(emails|enquiries))$/.test(t)) return { actions: [act('follow_through')], reply: '' };
  if (/^(status|how are things|who'?s waiting( on me)?|who is waiting( on me)?|what needs me|what'?s waiting|anything waiting)$/.test(t)) return { actions: [], reply: statusText() };
  if ((m = t.match(/^(?:approve|send|ok|yes)\s+(?:draft\s+)?#?(\d+)$/))) return { actions: [act('approve', { n: Number(m[1]) })], reply: '' };
  if ((m = t.match(/^skip\s+(?:draft\s+|alert\s+)?#?(\d+)$/))) return { actions: [act('skip', { n: Number(m[1]) })], reply: '' };
  if ((m = t.match(/^(?:done|dealt with)\s+#?(\d+)$/))) return { actions: [act('done', { n: Number(m[1]) })], reply: '' };
  if (/^(learn from (my )?clients|relearn|learn my style|update yourself)$/.test(t)) return { actions: [act('relearn')], reply: '' };
  if ((m = raw.trim().match(/^(?:set|change)\s+my\s+name\s+to\s+(.+)$/i))) return { actions: [act('set_name', { text: m[1].trim() })], reply: '' };
  if ((m = raw.trim().match(/^(?:skip|ignore|block)\s+(\+?[\d\s]{8,})$/i))) return { actions: [act('block', { person: m[1].trim() })], reply: '' };
  if ((m = raw.trim().match(/^(?:include|unblock|reply to)\s+(\+?[\d\s]{8,})(?:\s+again)?$/i))) return { actions: [act('include', { person: m[1].trim() }), act('unblock', { person: m[1].trim() })], reply: '' };
  return null;
}

/** Talk to the bot in plain English. Answers in Qp Homebase, or returns the answer (dashboard). */
/** What the chat needs to know about anyone mentioned: their recent messages, criteria and packs. */
async function mentionedContext(text, follow = false) {
  const t = String(text).toLowerCase();
  const d = t.replace(/\D/g, '');
  const people = [];
  // Any part of their name counts ("Skye" finds "Elena (Skye)"), but not everyday words.
  const COMMON = new Set(['property', 'properties', 'finder', 'deal', 'deals', 'homes', 'home', 'invest', 'investor', 'investments', 'ltd', 'the', 'and', 'group', 'estates', 'london', 'lettings', 'sales', 'unsaved', 'contact', 'whatsapp']);
  const words = new Set(t.split(/[^a-z0-9']+/).filter(Boolean));
  for (const [id, L] of Object.entries(leads)) {
    const nm = String(L.name || '').toLowerCase();
    const parts = nm.split(/[^a-z0-9']+/).filter((w) => w.length >= 3 && !COMMON.has(w));
    if ((nm.length >= 3 && t.includes(nm)) || parts.some((w) => words.has(w)) || (d.length >= 9 && numDigits(L.number || id).endsWith(d.slice(-10)))) people.push([id, L.name]);
  }
  for (const m of t.matchAll(/\+?\d[\d\s]{8,}\d/g)) {
    const who = await findChat(m[0]).catch(() => null);
    if (who && !people.some(([id]) => id === who.chatId)) people.push([who.chatId, who.name]);
  }
  const out = [];
  // "her", "him", "them": nobody named, so use whoever the last few chat messages were about.
  if (!people.length && !follow) {
    const recent = chatLog.slice(-6).map((m) => m.text).join(' ');
    return recent ? mentionedContext(recent, true) : '';
  }
  for (const [id, name] of people.slice(0, 3)) {
    const L = leads[id];
    const hist = await within(20_000, channelHistory(id, 60), []);
    out.push(`ABOUT ${name}:\n${L ? `Pipeline: ${L.stage} · ${criteriaText(L.details || {}).replace(/\n/g, ' · ')}\n${(L.packs || []).map((p, i) => `Pack #${i + 1} (${new Date(p.at).toLocaleDateString('en-GB')}): ${p.deals.map((x, j) => `${j + 1}. ${x.title}, ${x.area}, ${x.price}${x.url ? ` [listed on ${(() => { try { return new URL(x.url).hostname.replace(/^www\./, ''); } catch { return '?'; } })()}: ${x.url}]` : ''}`).join(' | ')}${p.files?.full ? ' · full details (after NDA) ready' : ''}`).join('\n')}\n` : ''}${memory.person(id)?.summary ? `What you know: ${memory.person(id).summary}\n` : ''}Recent chat (latest last):\n${hist.map((m) => `${m.fromMe ? 'ME' : 'THEM'}: ${clip(m.text, 600)}`).join('\n')}`);
  }
  return out.join('\n\n');
}

let pendingSend = null; // something you're asked to OK before it goes to a client
async function assistant(text, quoted, { reply = tellMe, via = 'whatsapp', images = [] } = {}) {
  // Photos you attached are kept (to show in the chat and to send on if you ask).
  const saved = images.slice(0, 6).map((url, i) => {
    const m = String(url).match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
    if (!m) return null;
    const file = `${Date.now()}-${i}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    fs.writeFileSync(path.join(uploadsDir, file), Buffer.from(m[2], 'base64'));
    return file;
  }).filter(Boolean);
  const history = chatLog.slice(-40).map((m) => `${m.who === 'you' ? 'OWNER' : 'YOU'}: ${clip(m.text, 1500)}${m.photos ? ` [${m.photos.length} photo(s)]` : ''}`).join('\n');
  logChat('you', text, via, saved);
  const say = async (msg) => {
    logChat('bot', msg, via);
    return reply(msg);
  };
  // Something waiting for your OK ("yes" sends it; anything else cancels it and is read as a new message).
  if (pendingSend && Date.now() - pendingSend.at < 30 * 60_000) {
    const p = pendingSend;
    pendingSend = null;
    if (/^(y|yes|yeah|yep|yup|send|send it|send them|go|go ahead|do it|ok|okay|confirm(ed)?|correct|👍|✅)\W*$/i.test(text.trim())) {
      const out = [];
      for (const a of p.actions) {
        try {
          out.push(`✓ ${await runAction(a, { images: p.images })}`);
        } catch (err) {
          out.push(`⚠️ ${err.message}`);
        }
      }
      activity.log('system', `You confirmed: ${out.join('; ')}`);
      return say(out.join('\n'));
    }
    if (/^(n|no|nope|cancel|stop|don'?t|leave it)\W*$/i.test(text.trim())) return say('Cancelled. Nothing was sent.');
  }
  pendingSend = null;
  // Simple commands are done straight away; anything else goes to OpenAI.
  let res = quoted || images.length ? null : localIntent(text);
  let note = '';
  if (!res) {
    try {
      const context = await mentionedContext(`${text} ${quoted || ''}`).catch(() => '');
      res = await controlAssistant({ config, message: text, quoted, state: `${assistantState()}${memory.instructions().length ? `\n\nYOUR STANDING INSTRUCTIONS: ${memory.instructions().map((i) => i.text).join(' | ')}` : ''}${context ? `\n\n${context}` : ''}`, history, images: images.slice(0, 6) });
    } catch (err) {
      res = localIntent(text);
      if (!res) return say(`⚠️ The AI isn't answering right now (${err.message.split('\n')[0]}), so I can only do the basics: pause, resume, run messages, status, approve 12, skip 12, set my name to …. Run Diagnostics shows what's wrong.`);
      note = "\n\n(The AI isn't answering right now, so I only understood the basics.)";
    }
  }
  if (!res) return say("Sorry, I didn't get that. Try saying it another way.");
  // Asked to respond / catch up but no action came back: do the catch-up anyway (never just say it).
  if (!(res.actions || []).length && /\b(respond to|reply to|answer|missed messages|catch ?up|run messages)\b/i.test(text)) {
    res.actions = [{ type: 'catch_up', n: 0, person: '', text: '', exact: false }];
  }
  // Drafts waiting for approval are only sent, skipped or closed when you clearly say so.
  const asked = !!quoted || /\b(approve|approved|send|sent|skip|ok|okay|yes|go ahead|reply|respond|tell|say|done|dealt)\b/i.test(text);
  const approvals = new Set(['approve', 'skip', 'reply_alert', 'done']);
  if (!asked && (res.actions || []).some((a) => approvals.has(a.type))) {
    res.actions = res.actions.filter((a) => !approvals.has(a.type));
    note += '\n\n(I left the drafts alone: say "approve 12" or "send Mei\'s draft" when you want one sent.)';
  }
  // Anything that sends something to a client waits for your "yes" first, with exactly what will go out.
  const SENDS = new Set(['send_attached_photos', 'send_property_photos', 'message_person', 'send_full_details', 'delete_sent', 'email_agents', 'send_email']);
  // Emails you ask for go straight out (email.sendWithoutAsking, on by default); everything else waits for your yes.
  const sends = (res.actions || []).filter((a) => (SENDS.has(a.type) && !(emailInstantly() && ['send_email', 'email_agents'].includes(a.type))) || (a.type === 'drive_folder' && a.exact));
  if (sends.length && config.chat?.confirmBeforeSending !== false) {
    const lines = [];
    for (const a of sends) {
      const who = a.person ? await findChat(a.person).catch(() => null) : null;
      const name = who?.name || a.person || 'them';
      if (a.type === 'message_person') {
        if (!a.exact && who) {
          a.text = (await writeAsOwner({ config, styleGuide: style.guide, contactName: who.name, history: await channelHistory(who.chatId, 20), instruction: a.text }).catch(() => null)) || a.text;
          a.exact = true; // what you approve is exactly what is sent
        }
        lines.push(`• Message to ${name}: "${a.text}"`);
      } else if (a.type === 'send_attached_photos') lines.push(`• Send ${name} the ${images.length} photo(s) you attached${a.text ? `, captioned "${a.text}"` : ''}`);
      else if (a.type === 'send_property_photos') {
        const groups = who ? packPhotos(who.chatId) || [] : [];
        const info = who ? (a.label === 'address' ? await packDealInfoFull(who.chatId) : packDealInfo(who.chatId)) : [];
        const n = a.n ? groups[a.n - 1]?.length || 0 : groups.flat().length;
        lines.push(`• Send ${name} ${n} photo(s) of ${a.n ? `deal ${a.n}` : 'the properties'} from their pack${a.label === 'address' ? `, each property labelled with its address${info.some((d) => d.address) ? `:\n${info.map((d, i) => (a.n && i !== a.n - 1 ? '' : `   Deal ${i + 1}: ${d.address || d.area}`)).filter(Boolean).join('\n')}` : ' (no addresses found: deal numbers instead)'}` : a.label === 'number' ? ', labelled Deal 1, Deal 2…' : ''}`);
      } else if (a.type === 'send_full_details') lines.push(`• Send ${name} the full details (addresses, listings, evidence) of their deal pack`);
      else if (a.type === 'drive_folder') lines.push(`• Make a Google Drive folder for ${name} and send them the link`);
      else if (a.type === 'email_agents' && who) {
        if (!email.ready()) {
          lines.push(`• Email the agents for ${name}: ⚠️ email isn't set up yet (handbook → Email), so this can't be sent`);
          continue;
        }
        a.drafts = await Promise.all((a.n ? [a.n] : packDealInfo(who.chatId).map((_, i) => i + 1)).map((n) => draftAgentEmail(who.chatId, n, a.text).catch((err) => ({ error: err.message, deal: n }))));
        lines.push(...a.drafts.map((m) => (m.error ? `• Deal ${m.deal}: ⚠️ ${m.error}` : `• Email from ${email.address()} to ${m.to} (${m.agent || 'agent'}, deal ${m.deal})\n   Subject: ${m.subject}\n   ${m.body.replace(/\n+/g, '\n   ')}`)));
      } else if (a.type === 'send_email') lines.push(`• Email from ${email.address()} to ${a.person}: ${a.exact ? `"${a.text}"` : `(written for you) ${a.text}`}`);
      else if (a.type === 'delete_sent') lines.push(`• Delete for everyone the ${a.n ? `last ${a.n}` : 'last batch of'} ${/photo/i.test(a.text || '') ? 'photos' : /message/i.test(a.text || '') ? 'messages' : 'things'} I sent ${name}`);
    }
    pendingSend = { actions: res.actions, images: images.slice(0, 6), at: Date.now() };
    res.actions = [];
    return say(`${res.reply ? `${res.reply}\n\n` : ''}Before I send anything:\n${lines.join('\n')}\n\nReply *yes* to send, or tell me what to change.`);
  }
  const done = [];
  for (const a of res.actions || []) {
    try {
      const out = await runAction(a, { images: images.slice(0, 6) });
      if (out) done.push(out);
    } catch (err) {
      done.push(`⚠️ ${err.message}`);
    }
  }
  activity.log('system', `You told the bot: "${clip(text, 120)}"${done.length ? ` → ${done.join('; ')}` : ''}`);
  // Say what was done (and anything that went wrong), so it's always clear something happened.
  const did = done.filter((d) => !d.startsWith('⚠️'));
  const failed = done.filter((d) => d.startsWith('⚠️'));
  // If everything it tried failed, don't show "On it…": just say what went wrong.
  // Your question is always answered; only if everything it tried failed is its own claim left out.
  const lines = [failed.length && !did.length ? '' : res.reply, did.length ? `✓ ${did.join('\n✓ ')}` : '', ...failed].filter(Boolean);
  return say((lines.join('\n') || 'Done.') + note);
}

/** Carry out one thing the owner asked for in plain English. Returns a short note of what happened. */
/** Send a photo (data: URL) to a chat on WhatsApp or LinkedIn. */
async function sendImage(chatId, dataUrl, caption = '', name = 'photo', meta = {}) {
  const m = String(dataUrl).match(/^data:(image\/[a-z+]+);base64,(.+)$/);
  if (!m) throw new Error('not a photo');
  const ext = m[1].split('/')[1].replace('jpeg', 'jpg');
  if (channelOf(chatId) === 'linkedin') {
    const file = path.join(uploadsDir, `${name}-${Date.now()}.${ext}`);
    fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
    return linkedin.chat(chatId).sendFile(file);
  }
  botMedia.add(chatId);
  return recordSent(chatId, await client.sendMessage(chatId, new MessageMedia(m[1], m[2], `${name}.${ext}`), caption ? { caption } : {}), 'photo', meta);
}

/** Photos of the deals in a client's latest pack (from the pack file), grouped by deal. */
/** As packDealInfo, but if the pack's layout hides the addresses, the AI reads them from it (once; kept with the pack). */
async function packDealInfoFull(chatId, pk) {
  const out = packDealInfo(chatId, pk);
  if (!out.length || out.every((d) => d.address)) return out;
  const L = leads[chatId];
  const pack = pk || latestPack(L);
  if (pack?.addresses) return out.map((d, i) => ({ ...d, address: d.address || pack.addresses[i] || '' }));
  const full = pack?.files?.full && path.join(paths.packsDir, pack.files.full);
  if (!full || !fs.existsSync(full)) return out;
  const text = fs.readFileSync(full, 'utf8').replace(/<img[^>]*>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
  const found = await readDealAddresses({ config, text }).catch(() => []);
  pack.addresses = out.map((_, i) => found.find((f) => f.n === i + 1)?.address || '');
  saveJson(paths.leads, leads);
  return out.map((d, i) => ({ ...d, address: d.address || pack.addresses[i] || '' }));
}
/** What to ask about a task's deals: the task's own question first, then the usual list for that kind of property. */
const COMMERCIAL_QUESTIONS = ['Is it still available?', 'Licences in place (e.g. off-licence / premises licence) and do they transfer?', 'Business sale (going concern) or vacant possession?', 'Lease: length left, rent, rent reviews, break clauses, who pays repairs', 'Weekly takings and accounts (last 2 years)', 'Is stock and equipment included? Stock at valuation?', 'Reason for selling', 'Business rates and service charge', 'Extra photos: inside, storage, outside', 'Can we view, and when?'];
function taskQuestions(t, pack) {
  const asked = (String(t.text).match(/\b(?:ask|check|find out)\b[^.?!]*[.?!]?/gi) || []).map((x) => x.trim().replace(/^./, (c) => c.toUpperCase()));
  const kind = `${t.text} ${(pack?.deals || []).map((d) => `${d.title} ${d.strategy || ''}`).join(' ')} ${leads[t.chatId]?.details?.strategy || ''}`;
  const base = /shop|retail|convenience|off.?licen|commercial|business|takings|lease(hold)? business|restaurant|cafe|takeaway|unit\b/i.test(kind) ? COMMERCIAL_QUESTIONS : AGENT_QUESTIONS;
  return [...new Set([...asked, ...base])].slice(0, 14);
}
/** A printable sheet with everything needed to do a task. */
function taskSheetHtml({ t, L, pack, info, agents, history, draft, questions }) {
  const e = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const d = L.details || {};
  const number = /@c\.us$/.test(t.chatId) ? `+${t.chatId.replace(/@.*/, '')}` : /^\d{10,13}$/.test(String(L.number || '')) ? `+${L.number}` : '';
  const channel = channelOf(t.chatId) === 'linkedin' ? 'LinkedIn' : 'WhatsApp';
  const brief = [['Strategy', d.strategy], ['Areas', d.areas], ['Budget', d.budget], ['Finance', d.finance], ['Timeline', d.timeline], ['Other', d.notes || d.other]].filter(([, v]) => v);
  const deals = info.map((x, i) => ({ ...x, ...(agents[i] || {}), price: pack?.deals?.[i]?.price || '', n: i + 1 }));
  const when = (x) => (x ? new Date(x).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
  const col = deals.length ? deals.map((x) => `<th>Deal ${x.n}</th>`).join('') : '<th>Answer</th>';
  const blanks = deals.length ? deals.map(() => '<td></td>').join('') : '<td></td>';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(t.name)} - task</title><style>
body{font:11.5px/1.45 -apple-system,Helvetica,Arial,sans-serif;color:#1d2433;margin:0}
h1{font-size:20px;margin:0 0 2px}h2{font-size:13.5px;margin:18px 0 6px;padding-bottom:3px;border-bottom:2px solid #1f6feb;color:#123}
.muted{color:#667085}.task{background:#eef4ff;border-left:4px solid #1f6feb;padding:9px 11px;border-radius:6px;font-size:13px;margin-top:10px}
table{width:100%;border-collapse:collapse;margin-top:4px}td,th{border:1px solid #d0d5dd;padding:5px 6px;text-align:left;vertical-align:top}th{background:#f2f4f7;font-size:11px}
.deal{border:1px solid #d0d5dd;border-radius:7px;padding:8px 10px;margin:7px 0;break-inside:avoid}.deal b{font-size:12.5px}
.kv{display:grid;grid-template-columns:110px 1fr;gap:2px 8px}.kv div:nth-child(odd){color:#667085}
.chat div{margin:2px 0;padding:4px 7px;border-radius:6px;max-width:85%}.me{background:#dcf8c6;margin-left:auto!important}.them{background:#f2f4f7}
.chat{display:flex;flex-direction:column}.box{border:1px solid #d0d5dd;border-radius:7px;padding:9px 11px;white-space:pre-wrap;break-inside:avoid}
.lines{height:70px;border:1px dashed #b5bdc9;border-radius:6px}a{color:#1f6feb;word-break:break-all}
</style></head><body>
<h1>${e(t.name || 'Client')}</h1>
<div class="muted">${e(channel)}${number ? ` · ${e(number)}` : ''}${L.stage ? ` · ${e(STAGE_NAMES[L.stage] || L.stage)}` : ''} · task added ${e(when(t.at))} · printed ${e(when(new Date()))}</div>
<div class="task"><b>To do:</b> ${e(t.text)}</div>
${brief.length ? `<h2>Their brief</h2><div class="kv">${brief.map(([k, v]) => `<div>${e(k)}</div><div>${e(v)}</div>`).join('')}</div>` : ''}
${L.stageNote ? `<p class="muted" style="margin:6px 0 0">${e(L.stageNote)}</p>` : ''}
${deals.length ? `<h2>The deals${pack?.at ? ` <span class="muted" style="font-weight:normal">(pack sent ${e(when(pack.at))})</span>` : ''}</h2>${deals.map((x) => `<div class="deal"><b>Deal ${x.n}: ${e(x.title || x.area || 'Property')}</b>${x.price ? ` · ${e(x.price)}` : ''}${t.called?.[x.n] ? ' · ✅ done' : ''}
<div class="kv" style="margin-top:4px">${[['Area', x.area], ['Address', x.address], ['Agent', [x.agent, x.branch].filter(Boolean).join(', ')], ['Phone', x.phone], ['Email', x.email], ['Listing', x.url ? `<a href="${e(x.url)}">${e(x.url)}</a>` : ''], ['Your notes', t.notes?.[x.n]]].filter(([, v]) => v).map(([k, v]) => `<div>${k}</div><div>${k === 'Listing' ? v : e(v)}</div>`).join('')}
${!x.agent && !x.phone && !x.email ? '<div>Agent</div><div>________________________ &nbsp; Phone ______________ &nbsp; Email ______________</div>' : ''}</div></div>`).join('')}` : '<h2>The deals</h2><p class="muted">No deal pack found for this task. Write the details here:</p><div class="lines"></div>'}
${questions.length ? `<h2>Ask the agent</h2><table><tr><th style="width:38%">Question</th>${col}</tr>${questions.map((q) => `<tr><td>☐ ${e(q)}</td>${blanks}</tr>`).join('')}</table>` : ''}
${history.length ? `<h2>What was said (latest messages)</h2><div class="chat">${history.slice(-14).map((m) => `<div class="${m.fromMe ? 'me' : 'them'}">${e(String(m.text).slice(0, 400))}</div>`).join('')}</div>` : ''}
${draft ? `<h2>Reply to send them once done</h2><div class="box">${e(draft)}</div>` : ''}
<h2>Notes</h2><div class="lines" style="height:110px"></div>
</body></html>`;
}
/** A client's latest pack that has files. */
function latestPack(L) {
  return [...(L?.packs ?? [])].reverse().find((p) => p.files?.full || p.files?.client);
}
/** The pack a task is about: the one whose deals (area, postcode, title, address) match the task's words best; else the latest. */
function packForTask(t) {
  const L = leads[t.chatId];
  const packs = (L?.packs ?? []).filter((p) => p.files?.full || p.files?.client);
  if (!packs.length) return null;
  const words = (x) => new Set(String(x || '').toLowerCase().match(/[a-z]{4,}|[a-z]{1,2}\d{1,2}[a-z]?/g) || []);
  const want = words(`${t.text} ${Object.values(t.notes || {}).join(' ')}`);
  ['deal', 'deals', 'agent', 'agents', 'check', 'with', 'from', 'that', 'this', 'they', 'them', 'have', 'shop', 'shops', 'property', 'properties', 'photos', 'extra', 'ask'].forEach((w) => want.delete(w));
  let best = null, bestScore = 0;
  packs.forEach((p, i) => {
    const have = words([...(p.deals || []).map((d) => `${d.area} ${d.title} ${d.address || ''}`), ...(p.addresses || [])].join(' '));
    const score = [...want].filter((w) => have.has(w)).length + i * 0.001;
    if (score > bestScore) [best, bestScore] = [p, score];
  });
  return bestScore >= 1 ? best : packs.at(-1);
}
/** Each deal in a client's latest pack: its area and (from the full details) its address. */
function packDealInfo(chatId, pk) {
  const L = leads[chatId];
  const pack = pk || latestPack(L);
  const out = (pack?.deals || []).map((d) => ({ area: d.area || '', title: d.title || '', url: d.url || '' }));
  const full = pack?.files?.full && path.join(paths.packsDir, pack.files.full);
  if (full && fs.existsSync(full)) {
    fs.readFileSync(full, 'utf8').split('class="acts"').forEach((part, i) => {
      const m = part.match(/📍<\/span><span>([^<]+)<\/span>/);
      if (m && out[i]) out[i].address = m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();
    });
  }
  return out;
}
/** A client's pack photos, with agent logos and watermarks blurred (pre-NDA safe). */
async function safePackPhotos(chatId, pk) {
  const groups = packPhotos(chatId, pk);
  if (!groups) return null;
  const out = [];
  for (const g of groups) out.push(await photoCleaner.cleanAll(g));
  return out;
}
function packPhotos(chatId, pk) {
  const L = leads[chatId];
  const pack = pk || latestPack(L);
  if (!pack) return null;
  const file = [pack.files.full, pack.files.client].find((f) => f && /\.html$/.test(f) && fs.existsSync(path.join(paths.packsDir, f)));
  if (!file) return null;
  const html = fs.readFileSync(path.join(paths.packsDir, file), 'utf8');
  const seen = new Set();
  return html.split('class="acts"').map((part) => [...part.matchAll(/src="(data:image\/[a-z+]+;base64,[^"]+)"/g)].map((x) => x[1]).filter((u) => !seen.has(u) && seen.add(u)));
}

async function runAction(a, ctx = {}) {
  const target = a.n ? alertsByNo.get(a.n) : null;
  switch (a.type) {
    case 'pause':
      config.mode = 'off';
      saveConfig();
      return 'paused';
    case 'resume':
      config.mode = 'auto';
      saveConfig();
      setTimeout(() => sweepUnread('catch up'), 2000);
      return 'resumed and catching up';
    case 'answer_chat': {
      if (!a.person) throw new Error('Who should I answer?');
      if (waStatus !== 'ready') throw new Error("WhatsApp isn't connected right now, so I can't answer yet.");
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find a chat for "${a.person}".`);
      const msgs = await within(20_000, (await getChat(who.chatId)).fetchMessages({ limit: 10 }), []);
      if (!msgs.length) throw new Error(`I couldn't read ${who.name}'s chat.`);
      if (msgs.at(-1).fromMe) return `${who.name}: the last message there is already yours, nothing to answer`;
      return answerNow(who.chatId, who.name);
    }
    case 'delete_sent': {
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find ${a.person}.`);
      if (channelOf(who.chatId) !== 'whatsapp') throw new Error("I can only take messages back on WhatsApp.");
      const kinds = /photo/i.test(a.text || '') ? ['photo'] : /message|text/i.test(a.text || '') ? ['message'] : ['photo', 'message', 'file'];
      const list = (sentIds[who.chatId] || []).filter((x) => kinds.includes(x.kind));
      if (!list.length) throw new Error(`I haven't sent ${who.name} any ${kinds.length === 1 ? kinds[0] + 's' : 'thing'} I can take back (only what the bot sent since this update, from the last 2 days).`);
      // The last batch: everything sent within 3 minutes of the most recent one.
      const pick = a.n ? list.slice(-a.n) : list.filter((x) => list.at(-1).at - x.at < 3 * 60_000);
      let ok = 0;
      const errs = [];
      for (const x of pick) {
        try {
          await deleteForEveryone(x.id);
          ok++;
          sentIds[who.chatId] = sentIds[who.chatId].filter((y) => y.id !== x.id);
        } catch (err) {
          errs.push(err.message);
        }
      }
      saveJson(sentIdsFile, sentIds);
      if (!ok) throw new Error(`I couldn't delete them (${errs[0]}).${/unknown|not a function|call/i.test(errs[0] || '') ? ' Press Restart WhatsApp in Diagnostics once, then ask me again.' : ''}`);
      activity.log('system', `Deleted ${ok} message(s) the bot had sent to ${who.name}`, { chatId: who.chatId });
      return `deleted ${ok} ${kinds.length === 1 ? kinds[0] : 'item'}${ok === 1 ? '' : 's'} I sent to ${who.name} (for everyone)${errs.length ? `; ${errs.length} couldn't be deleted` : ''}`;
    }
    case 'email_agents': {
      const who = await findChat(a.person);
      if (!who || !leads[who.chatId]) throw new Error(`${a.person} isn't in the pipeline.`);
      const drafts = a.drafts || (await Promise.all((a.n ? [a.n] : packDealInfo(who.chatId).map((_, i) => i + 1)).map((n) => draftAgentEmail(who.chatId, n, a.text).catch((err) => ({ error: err.message, deal: n })))));
      const out = [];
      for (const m of drafts) {
        if (m.error) { out.push(`deal ${m.deal}: ${m.error}`); continue; }
        try {
          await sendAgentEmail(who.chatId, m);
          out.push(`deal ${m.deal}: emailed ${m.to}`);
        } catch (err) {
          out.push(`deal ${m.deal}: not sent (${err.message})`);
        }
      }
      return `agent emails for ${who.name}:\n  ${out.join('\n  ')}`;
    }
    case 'send_email': {
      const to = String(a.person || '').trim();
      let subject = 'Hello', body = a.text;
      if (!a.exact) {
        const w = await writeAsOwner({ config, styleGuide: '', contactName: to, history: [], instruction: `Write a short, professional email (not a text message) saying: ${a.text}. First line: "Subject: ..." then a blank line, then the body, signed ${config.ownerName}.` }).catch(() => null);
        if (!w) throw new Error("The AI didn't write the email, so nothing was sent.");
        const m = w.match(/^Subject:\s*(.+)\n+([\s\S]*)$/i);
        subject = m ? m[1].trim() : 'Hello';
        body = m ? m[2].trim() : w;
      }
      await email.send({ to, subject, text: body });
      activity.log('system', `✉️ Emailed ${to}: "${clip(subject, 80)}"`);
      return `emailed ${to}: "${clip(subject, 80)}"`;
    }
    case 'add_task': {
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find ${a.person}.`);
      if (!a.text) throw new Error('What is the task?');
      const t = addTask(who.chatId, who.name, a.text);
      return `added to Your tasks: ${a.text}${t.kind === 'photos' ? ' (with their property photos ready to label)' : ''}`;
    }
    case 'drive_folder': {
      // A Google Drive folder: a client's pre-NDA property photos (one subfolder per deal) and their pack,
      // plus any photos you attached. exact = also send them the link.
      const who = a.person ? await findChat(a.person) : null;
      if (a.person && !who) throw new Error(`I couldn't find ${a.person}.`);
      const files = [];
      const toBuf = (url) => {
        const m = String(url).match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/);
        return m ? { ext: m[1] === 'jpeg' ? 'jpg' : m[1], data: Buffer.from(m[2], 'base64') } : null;
      };
      const L = who ? leads[who.chatId] : null;
      if (L) {
        const pack = [...(L.packs ?? [])].reverse().find((p) => p.files?.full || p.files?.client);
        const groups = (await safePackPhotos(who.chatId)) || [];
        groups.forEach((g, i) => {
          if (a.n && i !== a.n - 1) return;
          const area = pack?.deals?.[i]?.area || pack?.deals?.[i]?.title || '';
          g.forEach((url, j) => {
            const b = toBuf(url);
            if (b) files.push({ name: `Deal ${i + 1}${area ? ` - ${area}` : ''}/photo ${j + 1}.${b.ext}`, data: b.data });
          });
        });
        // Their pre-NDA pack (never the full details: that's only after the NDA, with "send the full details").
        const client = pack?.files?.client;
        if (client && fs.existsSync(path.join(paths.packsDir, client))) files.push({ name: `Deal pack for ${L.name}${path.extname(client)}`, data: fs.readFileSync(path.join(paths.packsDir, client)) });
      }
      (ctx.images || []).forEach((url, i) => {
        const b = toBuf(url);
        if (b) files.push({ name: `Photos/photo ${i + 1}.${b.ext}`, data: b.data });
      });
      const name = a.text || (who ? `${who.name} - ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : `Folder ${new Date().toLocaleDateString('en-GB')}`);
      const made = await drive.makeFolder(name, files);
      activity.log('system', `📁 Made a Google Drive folder "${made.name}" (${files.length} file${files.length === 1 ? '' : 's'})${made.link ? `: ${made.link}` : ''}`, who ? { chatId: who.chatId } : {});
      if (!made.link) return `made the folder "${made.name}" in Google Drive (${files.length} files), but Drive hasn't uploaded it yet, so I don't have its link. Is the Google Drive app running? Ask me again in a minute ("send ${who?.name || 'them'} the Drive folder")`;
      if (a.exact && who) {
        const note = (await writeAsOwner({ config, styleGuide: style.guide, contactName: who.name, history: await channelHistory(who.chatId, 10), instruction: `You're sending them a Google Drive folder${L ? ' with photos of the properties' : ''}. One short line introducing it; the link goes on the next line by itself.` }).catch(() => null));
        if (!note) throw new Error("the AI didn't answer, so nothing was sent (no fixed messages). Try again in a minute");
        await sendText(who.chatId, `${note}\n${made.link}`);
        return `made the Drive folder "${made.name}" (${files.length} files) and sent ${who.name} the link: ${made.link}`;
      }
      return `made the Drive folder "${made.name}" (${files.length} files): ${made.link}`;
    }
    case 'voice_note': {
      // "Raul's voice note says …": the same as swipe-replying to the voice-note alert.
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find ${a.person}.`);
      if (!a.text) throw new Error('Tell me what the voice note says.');
      let target = [...alertsByNo.values()].reverse().find((t) => t.chatId === who.chatId && t.voiceNote && !t.handled);
      if (!target) {
        const msgs = await within(20_000, (await getChat(who.chatId)).fetchMessages({ limit: 20 }), []);
        const vn = [...msgs].reverse().find((m) => !m.fromMe && ['ptt', 'audio'].includes(m.type));
        if (!vn) throw new Error(`I can't see a voice note from ${who.name}.`);
        target = { chatId: who.chatId, name: who.name, voiceNote: [vn.id._serialized] };
      }
      const said = target.voiceNote;
      target.voiceNote.forEach((id, i) => (handled[`vn:${id}`] = i === said.length - 1 ? a.text : '(see the next voice note)'));
      target.handled = true;
      saveAlerts();
      waitingOnYou.delete(who.chatId);
      saveJson(paths.handled, handled);
      return answerNow(who.chatId, who.name);
    }
    case 'remember': {
      const who = a.person ? await findChat(a.person) : null;
      if (a.person && !who) throw new Error(`I couldn't find ${a.person}.`);
      memory.remember(a.text, who?.chatId || null, who?.name || '');
      return who ? `noted about ${who.name}: "${clip(a.text, 120)}"` : `I'll always remember: "${clip(a.text, 120)}"`;
    }
    case 'forget': {
      const n = memory.forget(a.text);
      return n ? `forgot ${n} rule(s) about "${clip(a.text, 60)}"` : `nothing saved matched "${clip(a.text, 60)}"`;
    }
    case 'send_attached_photos': {
      if (!ctx.images?.length) throw new Error('Attach the photo(s) to your message first.');
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find ${a.person}.`);
      for (const [i, img] of ctx.images.entries()) await sendImage(who.chatId, img, i === 0 ? a.text : '');
      return `sent ${ctx.images.length} photo(s) to ${who.name}`;
    }
    case 'send_property_photos': {
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find ${a.person}.`);
      const groups = await safePackPhotos(who.chatId);
      if (!groups?.some((g) => g.length)) throw new Error(`I don't have photos from a deal pack for ${who.name}.`);
      if (a.label && a.label !== 'none') {
        // One caption per property: its deal number and area, or its address (from the full details).
        const info = await packDealInfoFull(who.chatId);
        let sent = 0;
        const note = (await writeAsOwner({ config, styleGuide: style.guide, contactName: who.name, history: await channelHistory(who.chatId, 10), instruction: `You're sending them the photos of ${a.n ? `deal ${a.n}` : 'each property'} from their deal pack, labelled with ${a.label === 'address' ? 'the address' : 'the deal number'}. One short line, no promises.` }).catch(() => null));
        if (!note) throw new Error("the AI didn't answer, so nothing was sent (no fixed messages). Try again in a minute");
        await sendText(who.chatId, note);
        for (const [i, g] of groups.entries()) {
          if (a.n && i !== a.n - 1) continue;
          const d = info[i] || {};
          const caption = `Deal ${i + 1}${a.label === 'address' && d.address ? ` · ${d.address}` : d.area ? ` · ${d.area}` : ''}`;
          for (const [j, img] of g.slice(0, 8).entries()) {
            await sendImage(who.chatId, img, j === 0 ? caption : '', 'property', { deal: i + 1, label: caption });
            sent++;
          }
        }
        if (a.label === 'address' && !info.some((d) => d.address)) return `sent ${who.name} ${sent} photo(s) labelled by deal number (I couldn't find the addresses in their pack)`;
        return `sent ${who.name} ${sent} photo(s), each property labelled with its ${a.label === 'address' ? 'address' : 'deal number'}`;
      }
      const pick = a.n && groups[a.n - 1]?.length ? groups[a.n - 1] : groups.flat();
      const photos = pick.slice(0, 6);
      const note = (await writeAsOwner({ config, styleGuide: style.guide, contactName: who.name, history: await channelHistory(who.chatId, 10), instruction: `You're sending them ${photos.length} more photos of ${a.n ? `deal ${a.n}` : 'the properties'} from their deal pack. One short line.` }).catch(() => null));
      if (!note) throw new Error("the AI didn't answer, so nothing was sent (no fixed messages). Try again in a minute");
      await sendText(who.chatId, note);
      for (const img of photos) await sendImage(who.chatId, img, '', 'property');
      return `sent ${who.name} ${photos.length} photo(s)${a.n ? ` of deal ${a.n}` : ''}`;
    }
    case 'send_full_details': {
      const who = await findChat(a.person);
      if (!who || !leads[who.chatId]) throw new Error(`${a.person || 'They'} isn't in the pipeline.`);
      return sendFullPack(who.chatId, a.n || 0);
    }
    case 'follow_through': {
      if (followRunning) return 'already going through your clients: give it a few minutes';
      const days = a.n > 0 ? a.n : 60;
      followThrough('you asked in Qp Homebase', { force: true, days }).then(async (r) => {
        const d = await dashboardApi.taskDoAll().catch((err) => ({ done: [], needsOk: [], manual: [`Doing your tasks failed: ${err.message}`], failed: [] }));
        const taskLines = [d.done.length ? `🤖 Tasks done:\n${d.done.map((x) => `• ${x}`).join('\n')}` : '', d.needsOk.length ? `👍 Need your OK (they send something to the client: press Do it on the dashboard):\n${d.needsOk.map((x) => `• ${x}`).join('\n')}` : '', [...d.manual, ...d.failed].length ? `🙋 Need you:\n${[...d.manual, ...d.failed].map((x) => `• ${x}`).join('\n')}` : ''].filter(Boolean).join('\n');
        if (taskLines) await tellMe(taskLines).catch(() => {});
        return r;
      }).then(
        (r) => tellMe(`✅ Went through ${r.checked + r.upToDate} client chat${r.checked + r.upToDate === 1 ? '' : 's'} from the last ${r.lookBack} days.\n${r.searching.length ? `🔎 Searching for: ${r.searching.join(', ')}\n` : ''}${r.needsYou.length ? `⏳ Waiting on you or the agent:\n${r.needsYou.map((x) => `• ${x}`).join('\n')}\n` : ''}${r.notReady.length ? `❓ Need details first: ${r.notReady.join('; ')}\n` : ''}${!r.searching.length && !r.needsYou.length && !r.notReady.length ? 'Nobody is waiting on anything.' : 'Emails and enquiries sent are in the Activity log; the rest is in Your tasks.'}`).catch(() => {}),
        (err) => tellMe(`❌ Going through your clients failed: ${err.message}`).catch(() => {}),
      );
      return `going through your client chats from the last ${days} days now: searching for anyone waiting on deals, emailing / enquiring with agents for anything only they can answer, and adding the rest to Your tasks. I'll message you when it's done (a few minutes)`;
    }
    case 'catch_up': {
      if (waStatus !== 'ready') throw new Error("WhatsApp isn't connected right now, so I can't go through messages yet. Link it on the Overview first.");
      for (const [id, at] of waitingOnYou) if (at !== Infinity) waitingOnYou.delete(id);
      const n = await sweepUnread('catch up', { ownerAsked: true });
      const r = sweepReport;
      return n ? `going through ${n} chat${n === 1 ? '' : 's'} now (${r.replying.map((x) => x.split(':')[0]).join(', ')}); I'll list what was actually sent when they're done` : `checked ${r?.checked ?? 0} chats: nothing unanswered${r?.withYou?.length ? ` (waiting for you: ${r.withYou.join(', ')})` : ''}`;
    }
    case 'include':
    case 'exclude':
    case 'block':
    case 'unblock': {
      if (!a.person) throw new Error('Who do you mean?');
      setListed(a.type, a.person);
      if (a.type === 'include' || a.type === 'unblock') setTimeout(() => sweepUnread('catch up'), 2000);
      return `${a.type}d ${a.person}`;
    }
    case 'approve':
      if (!target) throw new Error(`There's no draft #${a.n}.`);
      if (target.handled) throw new Error(`#${a.n} for ${target.name} has already been dealt with.`);
      if (waStatus !== 'ready' && channelOf(target.chatId) === 'whatsapp') throw new Error("WhatsApp isn't connected right now, so nothing was sent.");
      await answer(target, '✅');
      return `sent draft ${a.n}`;
    case 'skip':
      if (!target) throw new Error(`There's no alert #${a.n}.`);
      dashboardApi.skip(a.n);
      return `skipped ${a.n}`;
    case 'reply_alert':
      if (!target) throw new Error(`There's no alert #${a.n}.`);
      await answer(target, a.text);
      return `replied to ${target.name}`;
    case 'done':
      if (!target) throw new Error(`There's no alert #${a.n}.`);
      waitingOnYou.delete(target.chatId);
      clearTimeout(reminders.get(target.chatId));
      return `carrying on with ${target.name}`;
    case 'message_person': {
      const who = await findChat(a.person);
      if (!who) throw new Error(`I couldn't find ${a.person}.`);
      let words = a.text;
      if (!a.exact) {
        const hist = await channelHistory(who.chatId, 20);
        words = (await writeAsOwner({ config, styleGuide: style.guide, contactName: who.name, history: hist, instruction: a.text }).catch(() => null)) || a.text;
      }
      const ok = await sendText(who.chatId, words);
      return ok ? `messaged ${who.name}: "${clip(words, 120)}"` : `⚠️ couldn't message ${who.name}`;
    }
    case 'set_stage': {
      const who = await findChat(a.person);
      if (!who || !leads[who.chatId]) throw new Error(`${a.person} isn't in the pipeline yet.`);
      return changeStage(who.chatId, String(a.text || '').trim(), 'the chat');
    }
    case 'search_deals': {
      const who = await findChat(a.person);
      if (!who || !leads[who.chatId]) throw new Error(`${a.person} isn't in the pipeline yet.`);
      dashboardApi.search(who.chatId);
      return `searching deals for ${who.name}`;
    }
    case 'relearn':
      relearn().catch((err) => activity.log('error', `Relearning failed: ${err.message}`));
      return config.broker?.enabled ? 'reading your client chats to learn how you reply to clients (a few minutes; the result appears here)' : 'relearning your style';
    case 'digest': {
      if (!inbox.length) return 'No new messages since the last digest.';
      const summary = await summarise({ config, items: inbox });
      inbox.length = 0;
      return `Digest:\n${summary ?? 'Could not summarise this time.'}`;
    }
    case 'status':
      return statusText();
    case 'set_name':
      if (!a.text) throw new Error('What name?');
      config.ownerName = a.text.trim().slice(0, 60);
      saveConfig();
      return `name set to ${config.ownerName}`;
    default:
      return '';
  }
}

/** Add/remove someone on the excluded or blocked list. Matches the same person however they were written. */
function setListed(type, who) {
  const key = type.includes('block') ? 'blockList' : 'excludeList';
  const d = numDigits(who);
  const same = (e) => (d.length >= 8 ? numDigits(e).slice(-10) === d.slice(-10) : String(e).trim().toLowerCase() === who.trim().toLowerCase());
  const list = (config[key] ?? []).filter((e) => !same(e));
  if (type === 'exclude' || type === 'block') list.push(who.trim());
  config[key] = list;
  saveConfig();
}

async function onMine(msg) {
  const chat = await msg.getChat();
  const chatId = chat.id._serialized;
  const body = (msg.body || '').trim();

  if (await isControlChat(chat)) return onControl(msg);
  if (leads[chatId] && !body.startsWith(BOT_TAG)) leads[chatId].last = { text: clip(body || describe(msg), 160), fromMe: true, at: new Date().toISOString() };

  // A message in a normal chat: either the bot sent it, or you typed it yourself.
  if (msg.hasMedia && botMedia.has(chatId)) {
    botMedia.delete(chatId);
    return;
  }
  const key = `${chatId}|${body}`;
  if (botSends.has(key)) {
    botSends.delete(key);
    return;
  }
  youRepliedAt.set(chatId, new Date());
  handled[`mine:${chatId}`] = Date.now();
  // The bot held their question for you and you've answered it: learn the answer for next time.
  const held = handled[`holdq:${chatId}`];
  if (held && body.length >= 12) {
    if (memory.learnAnswer({ chatName: chat.name, question: held.q, answer: body })) activity.log('system', `Learned your answer to "${clip(held.q, 80)}", so the bot can answer that kind of question itself next time`, { chatId });
    delete handled[`holdq:${chatId}`];
  }
  saveJson(paths.handled, handled);
  waitingOnYou.delete(chatId);
  let cleared = false;
  for (const t of alertsByNo.values()) if (t.chatId === chatId && !t.handled) Object.assign(t, { handled: true, answeredDirectly: true }), (cleared = true);
  if (cleared) {
    awaitingApproval.delete(chatId);
    saveAlerts();
    activity.log('approved', `You replied to ${chat.name} yourself, so its waiting draft was cleared`, { chatId });
  }
  clearTimeout(reminders.get(chatId));
  // You're texting them: the bot holds off, and looks again a few minutes after your last message.
  // If they've replied to you by then, it carries on the conversation; if not, it does nothing.
  const entry = schedule[chatId] || (leads[chatId] ? { name: leads[chatId].name, number: leads[chatId].number } : null);
  if (entry) scheduleReply(chatId, { ...entry, dueAt: Date.now() + (config.youTakeOverMinutes ?? 3) * 60_000 + 15_000 });
  if (textOf(msg)) {
    addSample(style, chatId, chat.name, { them: lastFromThem.get(chatId) ?? null, me: body });
    saveStyleSoon();
  }
}

/** Send your answer (from homebase) to the person, and let the bot carry on in that chat. */
async function answer(target, rawText) {
  const text = rawText.trim();
  if (!text) return;
  if (target.handled) return tellMe(target.superseded ? `${target.name} has sent more since — reply to the newer draft instead.` : `That one for ${target.name} has already been dealt with.`);
  if (target.sending) return tellMe(`#${target.n} for ${target.name} is being sent already.`);
  if (target.voiceNote) return voiceNoteSaid(target, text);
  target.sending = true; // approving twice at once (dashboard + Qp Homebase) can't send it twice
  const approved = target.draft?.length && APPROVE.test(text);
  const toSend = approved ? target.draft : [text];
  try {
    const chat = await getChat(target.chatId);
    for (const [i, m] of toSend.entries()) {
      if (await alreadySent(chat, m)) continue; // never the same message twice
      if (i > 0) await sleep(rand([1, 3]));
      botSends.add(`${target.chatId}|${m}`);
      await chat.sendMessage(m);
      if (approved) rememberBotSent(m); // the bot's draft (your own words are yours to learn from)
    }
  } catch (err) {
    delete target.sending;
    await tellMe(`⚠️ Couldn't send to *${target.name}* (${err.message}). Nothing was marked as done: approve #${target.n} again when ${channelOf(target.chatId) === 'linkedin' ? 'LinkedIn' : 'WhatsApp'} is connected.`).catch(() => {});
    throw err;
  }
  delete target.sending;
  // Your own words to a question the bot held: learn them for next time.
  const held = handled[`holdq:${target.chatId}`];
  if (held && !approved) {
    memory.learnAnswer({ chatName: target.name, question: held.q, answer: text });
    delete handled[`holdq:${target.chatId}`];
    saveJson(paths.handled, handled);
  }
  for (const t of alertsByNo.values()) if (t.chatId === target.chatId && !t.handled) t.handled = true;
  awaitingApproval.delete(target.chatId);
  saveAlerts();
  // An approved deal pack: send the file (HTML or PDF) and record it as sent.
  if (target.packFor) {
    if (target.packFile && approved) {
      try {
        await sendPackFile(target.chatId, path.join(paths.packsDir, target.packFile), target.name);
      } catch (err) {
        await tellMe(`⚠️ Couldn't send the deal pack to ${target.name}: ${err.message}. Send it yourself: it's on the dashboard.`);
      }
    }
    const L = leads[target.packFor];
    if (L?.pendingPack) await packSent(target.packFor, L.pendingPack);
  }

  // An approved call request goes in the CRM (a custom time from the dashboard wins).
  const call = target.callOverride || target.call;
  if (call?.date && call?.time && (approved || target.callOverride)) await bookCall(target, call);
  else if (target.call && !approved) await tellMe(`Sent your reply to ${target.name}. The call wasn't booked: use the dashboard's "Confirm Call" if you agreed a time.`);
  if (target.matchId) {
    const m = network.updateMatch(target.matchId, { status: 'offered', offeredAt: new Date().toISOString() });
    if (m) activity.log('client', `🤝 Opportunity offered to ${target.name} (for ${network.get(m.seekerId)?.name || 'a contact'})`, { chatId: target.chatId });
  }
  waitingOnYou.delete(target.chatId);
  clearTimeout(reminders.get(target.chatId));
  if (!approved) {
    addSample(style, target.chatId, chat.name, { them: lastFromThem.get(target.chatId) ?? null, me: text });
    saveStyleSoon();
    // You changed the bot's draft: remember what it wrote and what you sent instead, to learn from.
    if (target.draft?.length) memory.correction({ chatName: target.name, them: target.latest || '', draft: target.draft.join(' / '), final: text });
  }
  activity.log('approved', `${approved ? 'Approved draft' : 'Your reply'} sent to ${target.name}: ${toSend.join(' / ')}`, { chatId: target.chatId });
  await tellMe(`${approved ? 'Draft approved and sent' : 'Sent'} to ${target.name}.`);
}

const HELP = `Just text me here in plain English, e.g.:
• "pause" / "back on"
• "reply to everyone you missed"
• "send Elena's draft" or swipe-reply ✅ on a draft
• "tell +44 7700 900123 I'll call them at 6"
• "stop replying to Mum" / "you can reply to Mum again"
• "who's waiting on me?" / "how's the pipeline?"

The old commands still work too:
!send N – send draft N as written
!skip N – send nothing for alert N
!reply N text – answer alert N
!done N – you've dealt with alert N, the bot can carry on in that chat
!exclude Name or +44… – never auto-reply to this person (their messages come here)
!include Name or +44… – let the bot reply to them again
!excluded – list excluded people
!block Name or +44… – ignore this person completely
!pause / !resume – stop / restart all auto-replies
!status – current settings
!learn – re-read your chats and relearn how you text
!style – show what it learned about how you text
!digest – AI summary of messages since the last digest`;

async function handleCommand(body) {
  const [cmd, ...rest] = body.split(/\s+/);
  const arg = rest.join(' ').trim();
  const n = parseInt(rest[0], 10);

  switch (cmd.toLowerCase()) {
    case '!help':
      return tellMe(HELP);
    case '!status':
      return tellMe(
        `Mode: *${config.mode}* · Alerts go to: ${homebaseId ? config.homebaseChat : 'Message yourself'}\nExcluded: ${config.excludeList?.length ? config.excludeList.join(', ') : 'nobody'}\nWaiting on you: ${waitingOnYou.size} chat(s)\nStyle learned from ${style.general?.length ?? 0} examples (${style.updatedAt ? new Date(style.updatedAt).toLocaleDateString('en-GB') : 'not yet'})`,
      );
    case '!reply': {
      const target = alertsByNo.get(n);
      if (!target) return tellMe(`No alert #${rest[0] ?? ''}.`);
      return answer(target, rest.slice(1).join(' '));
    }
    case '!send': {
      const target = alertsByNo.get(n);
      if (!target?.draft?.length) return tellMe(`No draft #${rest[0] ?? ''} to send.`);
      return answer(target, '✅');
    }
    case '!skip': {
      const target = alertsByNo.get(n);
      if (!target) return tellMe(`No alert #${rest[0] ?? ''}.`);
      target.handled = true;
      awaitingApproval.delete(target.chatId);
      saveAlerts();
      return tellMe(`OK, nothing sent to ${target.name}.`);
    }
    case '!done': {
      const target = alertsByNo.get(n);
      if (!target) return tellMe(`No alert #${rest[0] ?? ''}.`);
      waitingOnYou.delete(target.chatId);
      clearTimeout(reminders.get(target.chatId));
      return tellMe(`OK, I'll carry on replying to ${target.name}.`);
    }
    case '!exclude':
    case '!include':
    case '!block':
    case '!unblock': {
      if (!arg) return tellMe(`Add a name or number, e.g. ${cmd} Mum`);
      setListed(cmd.toLowerCase().slice(1), arg);
      if (['!include', '!unblock'].includes(cmd.toLowerCase())) setTimeout(() => sweepUnread('catch up'), 2000);
      const msgs = { '!exclude': `I won't reply to ${arg}. Their messages will come here.`, '!include': `I'll reply to ${arg} again.`, '!block': `Ignoring ${arg} completely.`, '!unblock': `${arg} unblocked.` };
      return tellMe(msgs[cmd.toLowerCase()]);
    }
    case '!excluded':
      return tellMe(`Excluded: ${config.excludeList?.length ? config.excludeList.join(', ') : 'nobody'}\nBlocked: ${config.blockList?.length ? config.blockList.join(', ') : 'nobody'}`);
    case '!pause':
      config.mode = 'off';
      saveConfig();
      return tellMe('Paused. Messages will come here without replies. Send !resume to start again.');
    case '!resume':
      config.mode = 'auto';
      saveConfig();
      setTimeout(() => sweepUnread('catch up'), 2000);
      return tellMe('Back on. Replying automatically, and catching up on anything missed.');
    case '!learn':
      return relearn();
    case '!run':
    case '!catchup':
    case '!missed':
      return tellMe(`Catching up on ${(await sweepUnread('catch up', { ownerAsked: true })) || 0} chat(s). I'll list what was sent when done.`);
    case '!style':
      return tellMe(style.guide ? `What I've learned about how you text:\n\n${clip(style.guide, 3500)}` : "I haven't learned your style yet. Send !learn.");
    case '!digest': {
      if (!inbox.length) return tellMe('No new messages since the last digest.');
      const summary = await summarise({ config, items: inbox });
      inbox.length = 0;
      return tellMe(`Digest:\n\n${summary ?? 'Could not summarise this time.'}`);
    }
    default:
      return assistant(body, '');
  }
}

// ---------- dashboard (http://localhost:4322 for the business number) ----------
const run = (cmd, args, timeout = 20_000) =>
  new Promise((resolve) => execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ err, out: String(stdout || ''), errOut: String(stderr || '') })));

let services = { checkedAt: null, claude: null, planner: null };
async function refreshServices() {
  const claudeBin = config.broker?.claudePath || 'claude';
  const [ver, auth] = await Promise.all([run(claudeBin, ['--version']), run(claudeBin, ['auth', 'status', '--json'])]);
  let loggedIn = false;
  try {
    loggedIn = !!JSON.parse(auth.out).loggedIn;
  } catch {
    // not signed in, or an older Claude Code
  }
  const hb = homebase.enabled ? await homebase.check() : null;
  const planner = !!hb;
  services = {
    checkedAt: new Date().toISOString(),
    claude: { installed: !ver.err, version: ver.out.trim(), loggedIn },
    planner: { enabled: homebase.enabled, reachable: planner, url: homebase.url(), dashboard: homebase.dashboardName, linked: !!hb?.businessId, dashboardFound: !!hb?.planId, error: planner ? null : homebase.status().error || null },
  };
}
refreshServices();
setInterval(refreshServices, 60_000).unref();

// Which version of the bot this is, and whether a newer one is out (checked every 30 minutes).
const BOT_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();
let latestVersion = null;
async function checkLatest() {
  try {
    const shaRes = await fetch('https://api.github.com/repos/jonahquartey584-source/Deal-Pro/commits/claude%2Fkeen-cerf-1ok1pd', { headers: { Accept: 'application/vnd.github.sha' }, signal: AbortSignal.timeout(10_000) });
    const sha = shaRes.ok ? (await shaRes.text()).trim() : '';
    const ref = /^[0-9a-f]{40}$/.test(sha) ? sha : 'claude/keen-cerf-1ok1pd';
    const res = await fetch(`https://raw.githubusercontent.com/jonahquartey584-source/Deal-Pro/${ref}/whatsapp-bot/package.json`, { signal: AbortSignal.timeout(10_000) });
    if (res.ok) latestVersion = (await res.json()).version || null;
  } catch {
    // offline: try again later
  }
}
const newer = (a, b) => {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
checkLatest();
setInterval(checkLatest, 30 * 60_000).unref();
console.log(`Bot version ${BOT_VERSION}`);

const fmtTime = (ts) => new Date(ts * 1000).toISOString();

const dashboardApi = {
  async state() {
    const approvals = [...alertsByNo.values()]
      .filter((t) => t.draft && !t.handled)
      .map((t) => ({ n: t.n, chatId: t.chatId, name: t.name, draft: t.draft, latest: t.latest, at: t.at, call: t.call || null }))
      .reverse();
    // The latest open alert per person (reminders repeat, so show each person once).
    const seen = new Set();
    const needsYou = [...alertsByNo.values()]
      .reverse()
      .filter((t) => !t.draft && !t.handled && Date.now() - Date.parse(t.at) < 7 * 86_400_000 && !seen.has(t.chatId) && seen.add(t.chatId))
      .map((t) => ({ n: t.n, chatId: t.chatId, name: t.name, body: t.body, at: t.at }))
      .slice(0, 30);
    const clients = Object.entries(leads)
      .map(([chatId, L]) => ({
        chatId,
        // WhatsApp's private IDs (…@lid) aren't phone numbers: don't show them as a name.
        name: chatId.endsWith('@lid') && /^\d{10,}$/.test(String(L.name || '').trim()) ? 'Unsaved contact (number hidden by WhatsApp)' : L.name,
        number: L.number,
        stage: L.stage || 'new',
        reviewing: L.reviewing && Date.now() - Date.parse(L.reviewing.at) < 5 * 60_000 ? L.reviewing : null,
        details: L.details || {},
        auto: !!L.auto,
        manual: !!L.manual,
        ready: isReady(L.details || {}, config),
        proceedWith: L.proceedWith || '',
        updatedAt: L.updatedAt,
        packs: (L.packs || []).map((p) => ({ at: p.at, deals: p.deals, files: p.files || null, fullSentAt: p.fullSentAt || null })),
        waitingOnYou: isWaitingOnYou(chatId),
        waitingFor: isWaitingOnYou(chatId) ? waitingReason.get(chatId) || '' : '',
        supplier: !!L.supplier,
        dealProReferral: !!L.dealProReferral,
        contract: L.contract || null,
        channel: channelOf(chatId),
        rental: isRental(L.details || {}),
        recovered: !!L.recovered,
        last: L.last || null,
        stageNote: L.stageNote || null,
      }))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return {
      profile: paths.profile,
      version: BOT_VERSION,
      latestVersion,
      updateAvailable: !!latestVersion && newer(latestVersion, BOT_VERSION),
      owner: config.ownerName,
      mode: config.mode,
      searchEngine: searchEngine(),
      dealProReady: dealPro.ready(),
      approvalMode: !!config.approval?.enabled,
      brokerEnabled: !!config.broker?.enabled,
      startedAt,
      whatsapp: {
        loading: waStatus === 'linking' ? waLoading : null,
        status: waStatus,
        name: client.info?.pushname || null,
        number: client.info?.wid?.user || null,
        qr: waStatus === 'waiting-for-scan' && lastQr ? await QRCode.toDataURL(lastQr, { width: 320, margin: 2 }) : null,
        code: waStatus === 'waiting-for-scan' ? lastCode : null,
        homebaseChat: config.homebaseChat,
        homebaseFound: !!homebaseId,
      },
      linkedin: linkedin.status(),
      replyProblems: [...replyProblems.entries()].map(([chatId, p]) => ({ chatId, ...p })),
      services: { ...services, openai: { keySet: (process.env.OPENAI_API_KEY || '').startsWith('sk-'), model: config.ai?.model || 'gpt-5-mini' }, ai: { provider: (config.ai?.provider || 'openai').toLowerCase(), model: (config.ai?.provider || 'openai') === 'claude' ? config.ai?.claudeModel || 'sonnet' : config.ai?.model || 'gpt-5-mini', openaiPaused: openaiPaused(), usage: aiUsage } },
      queue: { scheduledReplies: Object.keys(schedule).length, searchesRunning: searchRuns.filter((r) => r.status === 'running').length },
      approvals,
      needsYou,
      clients,
      searchQueue: [...queuedSearches],
      tasks: tasks.filter((t) => t.status === 'open').map(({ id, chatId, name, text, kind, at }) => ({ id, chatId, name, text, kind, at })),
      events: events.filter((e) => !e.cancelled && eventWhen(e) > Date.now() - 2 * 86_400_000).sort((a, b) => eventWhen(a) - eventWhen(b)),
      callRequests: [...alertsByNo.values()].filter((t) => t.call && !t.handled).map((t) => ({ n: t.n, name: t.name, chatId: t.chatId, when: t.call.when, date: t.call.date, time: t.call.time })),
      searches: searchRuns
        .slice(-40)
        .reverse()
        .map((r, i) => ({ ...r, files: r.files ? Object.fromEntries(Object.entries(r.files).filter(([, f]) => f && fs.existsSync(path.join(paths.packsDir, f)))) : r.files, steps: r.status === 'running' || i < 5 ? (r.steps || []).slice(-150) : undefined, stepCount: (r.steps || []).length, alive: r.status === 'running' ? searchProcs.has(r.id) : undefined })),
      style: { learnedFrom: style.general?.length ?? 0, updatedAt: style.updatedAt },
      network: {
        people: Object.values(network.people()).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))),
        matches: network
          .matches()
          .slice(-100)
          .reverse()
          .map((m) => ({ ...m, seekerName: network.get(m.seekerId)?.name || '?', investorName: network.get(m.investorId)?.name || '?', need: network.get(m.seekerId) ? needText(network.get(m.seekerId)) : '' })),
        scan: scanState,
      },
      prospects: Object.entries(prospects)
        .map(([chatId, p]) => ({ chatId, ...p }))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
      facebook: {
        contactLine: contactLine(),
        types: Object.fromEntries(Object.entries(GROUP_TYPES).map(([k, v]) => [k, v.label])),
        searches: GROUP_SEARCHES,
        groups: facebook
          .groups()
          .map((g) => ({ ...g, dueIn: facebook.dueIn(g), posts: (g.posts || []).slice(-3) }))
          .sort((a, b) => a.dueIn - b.dueIn),
      },
    };
  },

  /** Switch LinkedIn on (opens a window to sign in the first time) or off. */
  async linkedinSet({ enabled, replyToEveryone }) {
    config.linkedin = { checkEverySeconds: 120, maxMessagesPerHour: 15, threadsToCheck: 12, ...(config.linkedin || {}) };
    if (typeof replyToEveryone === 'boolean') config.linkedin.replyToEveryone = replyToEveryone;
    if (typeof enabled === 'boolean') {
      config.linkedin.enabled = enabled;
      saveConfig();
      if (enabled) {
        linkedin.connect().catch((err) => activity.log('error', `LinkedIn: ${err.message}`));
        activity.log('system', 'LinkedIn switched on: sign in in the window that opens (first time only)');
        return { ok: true, message: 'Opening LinkedIn. Sign in in the window that appears (first time only); the bot then carries on in the background.' };
      }
      await linkedin.stop();
      activity.log('system', 'LinkedIn switched off');
      return { ok: true, message: 'LinkedIn is off.' };
    }
    saveConfig();
    return { ok: true };
  },
  linkedinConnect() {
    if (config.linkedin?.enabled !== true) throw new HttpError(409, 'Switch LinkedIn on first.');
    linkedin.connect().catch((err) => activity.log('error', `LinkedIn: ${err.message}`));
    return { ok: true, message: 'Opening LinkedIn. Sign in if it asks.' };
  },
  async sendFullPack(chatId, index) {
    try {
      return { ok: true, message: await sendFullPack(chatId, Number(index) || 0) };
    } catch (err) {
      throw new HttpError(409, err.message);
    }
  },
  async ask(text, images = []) {
    const pics = (Array.isArray(images) ? images : []).filter((u) => /^data:image\/(jpeg|png|webp);base64,/.test(String(u))).slice(0, 6);
    const t = String(text || '').trim().slice(0, 2000) || (pics.length ? '(photo attached)' : '');
    if (!t) throw new HttpError(400, 'Type something.');
    // "I'm already signed in / I scanned it": check WhatsApp's own page instead of trusting the old status.
    if (waStatus !== 'ready' && hostMode && /(signed|logged|log) ?in|scanned|already (linked|connected)|qr (code )?(doesn'?t|does not|isn'?t|won'?t) work/i.test(t)) {
      const r = await this.fix('check-whatsapp').catch((err) => ({ message: err.message }));
      logChat('you', t, 'dashboard');
      logChat('bot', r.message, 'dashboard');
      return { reply: r.message, log: chatLog.slice(-60) };
    }
    const answer = await assistant(t, '', { reply: (x) => x, via: 'dashboard', images: pics });
    return { reply: answer || 'Done.', log: chatLog.slice(-60) };
  },
  /** A Google Drive folder for a client (and send them the link if asked). */
  async driveFolder(chatId, send) {
    if (!leads[chatId]) throw new HttpError(404, 'Unknown client');
    const message = await runAction({ type: 'drive_folder', n: 0, person: leads[chatId].number || leads[chatId].name, text: '', exact: send }, {}).catch((err) => {
      throw new HttpError(409, err.message);
    });
    return { ok: true, message };
  },
  /** One task with its tools: each property's photos and suggested label, and a message to send with them. */
  async task(id) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    // Each part has a time limit, so Open always shows something even if one part is slow or fails.
    const pk = packForTask(t);
    const info = (await within(20_000, packDealInfoFull(t.chatId, pk), [])) || [];
    const agents = t.kind === 'agents' ? (await within(30_000, packAgents(t.chatId, pk), [])) || [] : [];
    const allPhotos = (await within(20_000, safePackPhotos(t.chatId, pk), [])) || [];
    const groups = (t.kind === 'agents' ? info.map((_, i) => allPhotos[i] || []) : allPhotos).map((photos, i) => {
      const d = info[i] || {};
      return { deal: i + 1, notes: t.notes?.[i + 1] || '', done: !!t.called?.[i + 1], agent: agents[i] || null, address: d.address || '', area: d.area || '', title: d.title || '', url: d.url || '', label: `Deal ${i + 1}${/address/i.test(t.text) && d.address ? ` · ${d.address}` : d.area ? ` · ${d.area}` : ''}`, photos };
    }).filter((g) => g.photos.length || t.kind === 'agents');
    const history = (await within(15_000, channelHistory(t.chatId, 15), [])) || [];
    const draft = (await within(30_000, writeAsOwner({ config, styleGuide: style.guide, contactName: t.name, history, instruction: `You're now doing what you said: ${t.text}. One short line to go with it (the files follow). No new promises.` }), null)) || '';
    return { task: t, groups, draft, questions: t.kind === 'agents' ? taskQuestions(t, pk) : [] };
  },
  /** One task as a PDF (or HTML if there's no browser) with everything needed to do it, saved with the packs. */
  async taskPdf(id) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    const L = leads[t.chatId] || {};
    const pk = packForTask(t);
    const info = (await within(20_000, packDealInfoFull(t.chatId, pk), [])) || [];
    const agents = info.length ? (await within(45_000, packAgents(t.chatId, pk), [])) || [] : [];
    const history = (await within(15_000, channelHistory(t.chatId, 20), [])) || [];
    const draft = (await within(30_000, writeAsOwner({ config, styleGuide: style.guide, contactName: t.name, history, instruction: `You've now done this: ${t.text}. Write the short reply to send them with what you found, using [blanks] for the answers you don't have yet. No new promises.` }), null)) || '';
    const html = taskSheetHtml({ t, L, pack: pk, info, agents, history, draft, questions: taskQuestions(t, pk) });
    const base = `task-${String(t.name || 'client').replace(/[^\w]+/g, '-').slice(0, 40)}-${t.id}`;
    const nice = `${t.name || 'Client'} - task - ${new Date().toISOString().slice(0, 10)}`;
    fs.mkdirSync(paths.packsDir, { recursive: true });
    if (client.pupBrowser?.connected) {
      const page = await client.pupBrowser.newPage();
      try {
        await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
        fs.writeFileSync(path.join(paths.packsDir, `${base}.pdf`), await page.pdf({ format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' } }));
        return { ok: true, file: `${base}.pdf`, name: `${nice}.pdf` };
      } catch (err) {
        console.warn('Task PDF failed, saving HTML instead:', err.message);
      } finally {
        await page.close().catch(() => {});
      }
    }
    fs.writeFileSync(path.join(paths.packsDir, `${base}.html`), html);
    return { ok: true, file: `${base}.html`, name: `${nice}.html`, note: 'Saved as a web page (no browser running for a PDF). Open it and press Cmd+P to save as PDF.' };
  },
  /** Do a task: send the message, each property's photos with its label, and any files you added. */
  async taskSend(id, body) {
    const t = tasks.find((x) => x.id === id);
    if (!t || t.status !== 'open') throw new HttpError(404, 'That task has gone.');
    if (channelOf(t.chatId) === 'whatsapp' && waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected.');
    const all = (await safePackPhotos(t.chatId)) || [];
    let sent = 0;
    if (String(body.message || '').trim()) await sendText(t.chatId, String(body.message).trim());
    for (const g of Array.isArray(body.groups) ? body.groups : []) {
      const notes = String(g.notes || '').trim();
      if (g.sendNotes && notes && !(g.photos || []).length && !(g.extra || []).length) {
        await sendText(t.chatId, `${g.label}: ${notes}`);
        sent++;
      }
      if (g.sendNotes && notes) g.label = `${g.label}\n${notes}`;
      const photos = [...(all[g.deal - 1] || []).filter((_, j) => (g.photos || []).includes(j)), ...(g.extra || []).map((f) => f.data)];
      for (const [j, data] of photos.entries()) {
        await sendFileData(t.chatId, data, j === 0 ? String(g.label || '').slice(0, 200) : '', (g.extra || [])[j - (photos.length - (g.extra || []).length)]?.name || 'photo', { deal: g.deal, label: g.label });
        sent++;
      }
    }
    for (const f of Array.isArray(body.files) ? body.files : []) {
      await sendFileData(t.chatId, f.data, '', f.name || 'file');
      sent++;
    }
    Object.assign(t, { status: 'done', doneAt: new Date().toISOString(), sent });
    saveTasks();
    activity.log('client', `✅ Task done for ${t.name}: ${t.text} (${sent} file${sent === 1 ? '' : 's'} sent)`, { chatId: t.chatId });
    return { ok: true, message: `Sent to ${t.name}${sent ? `: ${sent} file${sent === 1 ? '' : 's'}` : ''}.` };
  },
  /** Your tasks: draft the email to one agent (you check it, then send). */
  async taskEmailDraft(id, deal) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    if (!email.ready()) throw new HttpError(409, "Email isn't set up yet: see the handbook → Email.");
    return draftAgentEmail(t.chatId, Number(deal), t.text, packForTask(t)).then((m) => ({ ...m, from: email.address() })).catch((err) => {
      throw new HttpError(409, err.message);
    });
  },
  async taskEmailSend(id, m) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    await sendAgentEmail(t.chatId, { to: String(m.to || ''), subject: String(m.subject || ''), body: String(m.body || ''), deal: Number(m.deal), address: String(m.address || ''), agent: String(m.agent || '') }).catch((err) => {
      throw new HttpError(409, err.message);
    });
    return { ok: true, message: `Sent from ${email.address()} to ${m.to}` };
  },
  taskAdd(chatId, text) {
    if (!leads[chatId] && !String(chatId).includes('@') && !String(chatId).startsWith('li:')) throw new HttpError(404, 'Pick a client.');
    if (!String(text || '').trim()) throw new HttpError(400, 'Write the task.');
    addTask(chatId, leads[chatId]?.name || chatId, String(text).trim().slice(0, 300));
    return { ok: true };
  },
  /** Save what the agents told you (room sizes etc.) and who you've called, without sending anything. */
  taskNotes(id, notes, called) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    t.notes = { ...(t.notes || {}), ...(notes && typeof notes === 'object' ? notes : {}) };
    t.called = { ...(t.called || {}), ...(called && typeof called === 'object' ? called : {}) };
    saveTasks();
    return { ok: true };
  },
  async taskDo(id, sendToClient) {
    const t = tasks.find((x) => x.id === id && x.status === 'open');
    if (!t) throw new HttpError(404, 'That task has gone.');
    return doTask(t, { sendToClient: !!sendToClient }).catch((err) => {
      throw new HttpError(409, err.message);
    });
  },
  /** Do every open task the bot can do on its own (no messages to clients without your OK). */
  async taskDoAll({ auto = false } = {}) {
    if (taskRunAll) throw new HttpError(409, 'Already working through your tasks.');
    taskRunAll = true;
    const out = { done: [], needsOk: [], manual: [], failed: [] };
    try {
      for (const t of tasks.filter((x) => x.status === 'open' && !(auto && (x.waitingOnAgents || x.plan?.action === 'manual' || x.needsOkAt)))) {
        const r = await doTask(t).catch((err) => ({ ok: false, message: `${t.name}: ${err.message}` }));
        (r.ok ? out.done : r.needsOk ? out.needsOk : r.manual ? out.manual : out.failed).push(r.needsOk ? `${t.name}: ${r.message}` : r.message);
      }
    } finally {
      taskRunAll = false;
    }
    activity.log('system', `🤖 Did your tasks: ${out.done.length} done, ${out.needsOk.length} need your OK, ${out.manual.length + out.failed.length} need you`);
    return out;
  },
  taskDone(id) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    Object.assign(t, { status: 'done', doneAt: new Date().toISOString() });
    saveTasks();
    return { ok: true };
  },
  /** Schedule: add something by hand, or remove it. */
  addEvent(input) {
    const e = { kind: ['call', 'meeting', 'viewing', 'event'].includes(input.kind) ? input.kind : 'event', title: String(input.title || '').trim().slice(0, 120), date: String(input.date || ''), time: String(input.time || ''), minutes: Number(input.minutes) || 30, place: String(input.place || '').slice(0, 120), who: String(input.who || '').slice(0, 60), source: 'manual' };
    if (!e.title) throw new HttpError(400, 'Give it a title.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date)) throw new HttpError(400, 'Pick a date.');
    addEvent(e);
    activity.log('system', `${KIND_ICON[e.kind]} You added to your schedule: ${e.title}, ${eventLabel(e)}`);
    return { ok: true };
  },
  removeEvent(id) {
    const e = events.find((x) => x.id === id);
    if (!e) throw new HttpError(404, 'Not found');
    e.cancelled = true;
    saveEvents();
    return { ok: true };
  },
  /** "Learn from clients": runs in the background; the result appears in the chat. */
  learnClients() {
    if (learningClients) throw new HttpError(409, 'Already learning from your client chats: give it a few minutes.');
    if (waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected.');
    learnClients().catch((err) => {
      activity.log('error', `Learning from client chats failed: ${err.message}`);
      logChat('bot', `⚠️ Learning from your client chats didn't finish: ${err.message}`, 'dashboard');
    });
    return { ok: true, message: 'Reading your client chats now. It takes a few minutes; what it learned appears in the chat.' };
  },
  /** "Run messages": go through every chat now and answer anything that was missed. */
  async runMessages() {
    if (waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected.');
    for (const [id, at] of waitingOnYou) if (at !== Infinity) waitingOnYou.delete(id);
    if (sweeping) await sleep(3000);
    await sweepUnread('catch up', { ownerAsked: true });
    if (linkedin.status().state === 'ready') linkedin.pollNow();
    followThrough('run messages', { force: true }).catch(() => {}); // and anyone waiting on deals or a pack
    const r = sweepReport || { checked: 0, replying: [], alreadyQueued: [], skipped: [], withYou: [], failing: [], upToDate: 0 };
    activity.log('system', `Run messages: checked ${r.checked} chats, replying to ${r.replying.length}`);
    return r;
  },
  askHistory() {
    return { log: chatLog.slice(-60) };
  },
  /** Who's waiting on you: go through every active client now (deals → search; the rest → a task for you). */
  async followThrough(days) {
    if (!config.broker?.enabled) throw new HttpError(409, 'The deal search is turned off in the settings (broker.enabled).');
    if (followRunning) throw new HttpError(409, 'Already going through your clients: give it a minute.');
    return await followThrough('you asked', { force: true, days: Number(days) || 0 });
  },
  async linkedinShow() {
    await linkedin.showWindow();
    return { ok: true, message: 'The LinkedIn window is up. Minimise it again (yellow button) when you are done; don\'t close it.' };
  },
  linkedinCheck() {
    linkedin.pollNow();
    return { ok: true, message: 'Checking LinkedIn now.' };
  },

  fbSaveGroup(input) {
    const g = facebook.save(input);
    activity.log('system', `Facebook group saved: ${g.name} (${GROUP_TYPES[g.type].label})`);
    return { ok: true, id: g.id };
  },
  fbRemoveGroup(id) {
    facebook.remove(id);
    return { ok: true };
  },
  async fbWrite(id) {
    const g = facebook.get(id);
    if (!g) throw new HttpError(404, 'Unknown group');
    const line = contactLine();
    if (!line) throw new HttpError(409, 'Set the number to put at the bottom of posts first (or link WhatsApp so the bot knows it).');
    const text = await writeGroupPost({ config, styleGuide: style.guide, group: g, typeInfo: GROUP_TYPES[g.type], contactNumber: line, previous: (g.posts || []).slice(-3).map((p) => p.text) }).catch((err) => {
      throw new HttpError(502, `Couldn't write the post: ${err.message}`);
    });
    if (!text) throw new HttpError(502, "Couldn't write the post this time. Try again.");
    return { text };
  },
  fbPosted(id, text) {
    const g = facebook.markPosted(id, text);
    if (!g) throw new HttpError(404, 'Unknown group');
    activity.log('system', `📣 Posted in Facebook group: ${g.name}`);
    return { ok: true };
  },
  fbSetContact(line) {
    config.facebook = { ...(config.facebook || {}), contactLine: String(line || '').trim().slice(0, 120) };
    saveConfig();
    return { ok: true };
  },

  /** Add or edit someone in your network by hand. */
  savePerson(input) {
    const digits = String(input.number || '').replace(/\D/g, '').replace(/^0(?=7\d{9}$)/, '44');
    const id = input.id || (digits.length >= 8 ? `${digits}@c.us` : null);
    if (!id) throw new HttpError(400, 'Add their WhatsApp number with the country code, e.g. +44 7700 900123.');
    if (!String(input.name || network.get(id)?.name || '').trim()) throw new HttpError(400, 'Add their name.');
    const p = network.set(id, { ...input, number: digits || network.get(id)?.number });
    activity.log('client', `Network: saved ${p.name} as ${p.role.replace('_', ' ')}`, { chatId: id });
    if (network.isSeeker(p)) queueMatch(id);
    if (network.isInvestor(p)) for (const sk of network.seekers()) if (sk.id !== id) queueMatch(sk.id);
    return { ok: true, id };
  },

  removePerson(id) {
    if (!network.get(id)) throw new HttpError(404, 'Unknown person');
    network.remove(id);
    return { ok: true };
  },

  async matchAction({ id, action }) {
    const m = network.matches().find((x) => x.id === id);
    if (!m) throw new HttpError(404, 'Unknown match');
    if (action === 'dismiss') {
      network.updateMatch(id, { status: 'dismissed' });
      for (const t of alertsByNo.values()) if (t.matchId === id && !t.handled) t.handled = true;
      saveAlerts();
    } else if (action === 'introduced') {
      network.updateMatch(id, { status: 'introduced', introducedAt: new Date().toISOString() });
      activity.log('client', `🤝 You introduced ${network.get(m.investorId)?.name} to ${network.get(m.seekerId)?.name}`);
    } else if (action === 'rematch') {
      network.updateMatch(id, { status: 'dismissed', needKey: '' });
      queueMatch(m.seekerId);
    } else throw new HttpError(400, 'Unknown action');
    return { ok: true };
  },

  scanNetwork() {
    if (scanState.running) throw new HttpError(409, 'A scan is already running.');
    scanNetwork().catch((err) => {
      scanState = { ...scanState, running: false };
      activity.log('error', `Network scan failed: ${err.message}`);
    });
    return { ok: true, message: 'Reading your chats — this takes a few minutes. Progress shows on this page.' };
  },

  /** Move a client to another stage from the dashboard: the bot reads the chat to see why and searches if they need deals. */
  async setStage(chatId, stage) {
    if (!leads[chatId]) throw new HttpError(404, 'Unknown client');
    try {
      return { ok: true, message: await changeStage(chatId, String(stage), 'the dashboard') };
    } catch (err) {
      throw new HttpError(409, err.message);
    }
  },

  /** Show this chat in the bot's own WhatsApp window (works even when WhatsApp hides the number). */
  async openInWhatsApp(chatId) {
    if (!/^[\w.-]+@(c\.us|lid|g\.us)$/.test(String(chatId))) throw new HttpError(400, 'Unknown chat');
    if (waStatus !== 'ready') throw new HttpError(409, "WhatsApp isn't connected right now.");
    if (hostMode) await client.call('openChat', chatId);
    else {
      await client.interface.openChatWindow(chatId);
      await client.pupPage?.bringToFront().catch(() => {});
    }
    return { ok: true, message: showWindow ? 'Opened in the bot\'s WhatsApp window.' : 'Opened, but the bot\'s WhatsApp window is hidden: start the bot with npm run show -- business to see it.' };
  },

  async chat(chatId) {
    if (waStatus !== 'ready' && !String(chatId).startsWith('li:')) return { name: leads[chatId]?.name || '', messages: [], note: "WhatsApp isn't connected right now, so the conversation can't be loaded here. Use \"Open in WhatsApp\" to see it in the app." };
    if (!/^([\w.-]+@(c\.us|lid|g\.us)|li:[\w=%.-]+)$/.test(chatId)) throw new HttpError(400, 'Unknown chat');
    if (channelOf(chatId) === 'linkedin' && linkedin.status().state !== 'ready') return { name: leads[chatId]?.name || '', messages: [], note: "LinkedIn isn't connected right now. Use \"Open in LinkedIn\" to see the conversation there." };
    const chat = await getChat(chatId).catch(() => null);
    if (!chat) return { name: leads[chatId]?.name || '', messages: [] };
    const msgs = await within(30_000, chat.fetchMessages({ limit: 40 }), null);
    if (!msgs) return { name: chat.name, messages: [], note: "The conversation didn't load in time. Try again, or use \"Open in WhatsApp\"." };
    return { name: chat.name, messages: msgs.map((m) => ({ fromMe: m.fromMe, text: describe(m), at: fmtTime(m.timestamp) })) };
  },

  /** Rewrite a waiting draft the way you ask; it becomes the new draft (Approve & Send sends it). */
  async rewrite(n, text, instruction) {
    const target = alertsByNo.get(n);
    if (!target || target.handled) throw new HttpError(404, 'That draft has already been dealt with.');
    if (!String(instruction || '').trim()) throw new HttpError(400, 'Type how you want it changed, e.g. "shorter" or "ask about their budget".');
    const history = await channelHistory(target.chatId, 12);
    const out = await rewriteDraft({ config, styleGuide: style.guide, contactName: target.name, history, draft: String(text || target.draft?.join('\n') || ''), instruction: String(instruction).slice(0, 500) }).catch((err) => {
      throw new HttpError(502, `The AI couldn't rewrite it: ${err.message}`);
    });
    if (!out) throw new HttpError(502, "The AI couldn't rewrite it this time. Try again.");
    const before = (target.draft || []).join(' / ');
    target.draft = out.split('\n').filter(Boolean);
    saveAlerts();
    memory.correction({ chatName: target.name, them: target.latest || '', draft: before, final: target.draft.join(' / ') });
    return { text: out };
  },
  async approve(n, text, call) {
    const target = alertsByNo.get(n);
    if (call && target?.call) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(call.date || '') || !/^\d{2}:\d{2}$/.test(call.time || '')) throw new HttpError(400, 'Pick a date and time for the call.');
      target.callOverride = { ...target.call, date: call.date, time: call.time, minutes: Number(call.minutes) || target.call.minutes || 30 };
    }
    if (!target) throw new HttpError(404, `No alert #${n}`);
    if (target.handled) throw new HttpError(409, target.superseded ? `${target.name} has sent more since — use the newer draft.` : target.answeredDirectly ? `You already replied to ${target.name} yourself.` : 'That one has already been dealt with.');
    if (waStatus !== 'ready') throw new HttpError(409, "WhatsApp isn't connected right now, so nothing was sent. Run diagnostics.");
    await answer(target, text || '✅');
    return { ok: true };
  },

  skip(n) {
    const target = alertsByNo.get(n);
    if (!target) throw new HttpError(404, `No alert #${n}`);
    for (const t of alertsByNo.values()) if (t.chatId === target.chatId && !t.handled) t.handled = true;
    awaitingApproval.delete(target.chatId);
    waitingOnYou.delete(target.chatId);
    clearTimeout(reminders.get(target.chatId));
    saveAlerts();
    activity.log('approved', `Skipped: nothing sent to ${target.name}`, { chatId: target.chatId });
    return { ok: true };
  },

  setMode(mode) {
    if (!['auto', 'off'].includes(mode)) throw new HttpError(400, 'Mode must be auto or off');
    config.mode = mode;
    saveConfig();
    activity.log('system', mode === 'off' ? '⏸ Paused from the dashboard: no automatic replies' : '▶️ Resumed from the dashboard');
    return { ok: true };
  },

  /** Switch which search finds deals: Claude or Deal Pro. */
  setSearchEngine(engine) {
    if (!['claude', 'dealpro'].includes(engine)) throw new HttpError(400, 'The search must be claude or dealpro');
    if (engine === 'dealpro' && !dealPro.ready()) throw new HttpError(409, 'Deal Pro isn\'t set up yet: add "dealPro": { "email": "…" } to the settings and DEALPRO_PASSWORD in Terminal (see the handbook → Deal Pro search).');
    config.broker = { ...(config.broker || {}), searchEngine: engine };
    saveConfig();
    activity.log('system', `🔎 Deal searches now run on ${engineName(engine)}`);
    return { ok: true, engine };
  },

  search(chatId, engine) {
    const L = leads[chatId];
    if (engine === 'dealpro' && !dealPro.ready()) throw new HttpError(409, 'Deal Pro isn\'t set up: add dealPro.email in the settings and DEALPRO_PASSWORD in Terminal.');
    if (!L) throw new HttpError(404, 'Unknown client');
    if (!config.broker?.enabled) throw new HttpError(409, 'The deal search is turned off in the settings (broker.enabled).');
    if (!isReady(L.details || {}, config)) throw new HttpError(409, `Add their ${(config.broker.requiredFields ?? ['strategy', 'areas', 'budget']).filter((f) => !L.details?.[f]).join(', ')} first.`);
    if (L.stage === 'searching') throw new HttpError(409, 'A search for this client is already running.');
    if (waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected to send the deal pack.');
    if (['claude', 'dealpro'].includes(engine)) L.nextEngine = engine;
    queueSearch(chatId, { force: true });
    return { ok: true };
  },

  /** Stop a running Claude search. */
  stopSearch(id, chatId) {
    if (chatId && !searchRuns.some((r) => r.chatId === chatId && r.status === 'running')) {
      // Still waiting in the queue: take it out.
      const L = leads[chatId];
      if (!L || L.stage !== 'searching') throw new HttpError(404, 'No search is waiting for this client.');
      cancelledSearches.add(chatId);
      Object.assign(L, { stage: (L.packs || []).length ? 'sent' : 'new', searchedKey: criteriaKey(L.details) });
      saveJson(paths.leads, leads);
      activity.log('search', `Queued search for ${L.name} cancelled from the dashboard`, { chatId });
      return { ok: true };
    }
    if (chatId) id = searchRuns.filter((r) => r.chatId === chatId && r.status === 'running').at(-1).id;
    const run = searchRuns.find((r) => r.id === Number(id));
    if (!run || run.status !== 'running') throw new HttpError(404, 'That search is not running.');
    const child = searchProcs.get(run.id);
    if (child) {
      child.stoppedByUser = true;
      child.kill('SIGTERM');
    } else {
      // not running any more (e.g. the bot restarted): just mark it
      Object.assign(run, { status: 'failed', error: 'Stopped by you from the dashboard.', finishedAt: new Date().toISOString() });
      const L = leads[run.chatId];
      if (L?.stage === 'searching') Object.assign(L, { stage: restStage(L), searchedKey: null });
      saveJson(paths.searches, searchRuns);
      saveJson(paths.leads, leads);
    }
    activity.log('search', `${engineName(run.engine)} search for ${run.name} stopped from the dashboard`, { chatId: run.chatId });
    return { ok: true };
  },

  /** Log a client in by hand (e.g. from a call or Facebook), or edit their details. */
  async saveClient(input) {
    const digits = String(input.number || '').replace(/\D/g, '').replace(/^0(?=7\d{9}$)/, '44');
    const chatId = input.chatId || (digits.length >= 8 ? `${digits}@c.us` : null);
    if (!chatId) throw new HttpError(400, 'Add their WhatsApp number with the country code, e.g. +44 7700 900123.');
    const name = String(input.name || '').trim().slice(0, 80);
    if (!name && !leads[chatId]) throw new HttpError(400, 'Add their name.');
    const details = Object.fromEntries(LEAD_FIELDS.map((f) => [f, String(input.details?.[f] ?? leads[chatId]?.details?.[f] ?? '').trim().slice(0, 300)]).filter(([, v]) => v));
    const isNew = !leads[chatId];
    delete handled[`removed:${chatId}`];
    leads[chatId] = { stage: 'new', packs: [], ...leads[chatId], name: name || leads[chatId].name, number: digits || leads[chatId]?.number, details, auto: true, manual: leads[chatId]?.manual ?? isNew, updatedAt: new Date().toISOString() };
    saveJson(paths.leads, leads);
    activity.log('client', `${isNew ? 'Client logged in by hand' : 'Client details edited'}: ${leads[chatId].name} — ${short(details) || 'no criteria yet'}`, { chatId });
    await syncHomebase(chatId);
    return { ok: true, chatId };
  },

  removeClient(chatId) {
    if (!leads[chatId]) throw new HttpError(404, 'Unknown client');
    const name = leads[chatId].name;
    delete leads[chatId];
    saveJson(paths.leads, leads);
    handled[`removed:${chatId}`] = true; // so it isn't restored from the search history
    saveJson(paths.handled, handled);
    activity.log('client', `Client removed from the pipeline: ${name}`, { chatId });
    return { ok: true };
  },

  uploadPath(name) {
    const file = path.basename(String(name));
    return /^[\w-]+\.(jpg|png|webp)$/.test(file) ? path.join(uploadsDir, file) : null;
  },
  packPath(name) {
    const file = path.basename(String(name));
    if (/^enquiry-\d+\.png$/.test(file)) return path.join(paths.packsDir, 'enquiries', file);
    return /\.(pdf|html)$/.test(file) ? path.join(paths.packsDir, file) : null;
  },

  enquirySignIn() {
    enquirer.signIn().then((m) => activity.log('system', m)).catch((err) => activity.log('error', `Enquiry browser: ${err.message}`));
    return { ok: true, message: 'Opening a Chrome window on Rightmove: sign in there, then press "Check sign-in".' };
  },
  async enquiryCheck() {
    const ok = await within(90_000, enquirer.check(), null);
    if (ok === null) throw new HttpError(409, 'The bot\'s browser didn\'t open. Run Diagnostics.');
    return { ok, message: ok ? '✅ Signed in to Rightmove: the bot can send enquiries on listings.' : 'Not signed in yet. Sign in in the window that opened, then check again.' };
  },
  /** From a task: enquire on one deal's listing (and email the agent if their email is known). */
  async taskEnquire(id, deal) {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'That task has gone.');
    const c = await contactAgent(t.chatId, Number(deal), t.text, packForTask(t)).catch((err) => {
      throw new HttpError(409, err.message);
    });
    if (!c.done.length) throw new HttpError(409, c.why || 'Nothing was sent.');
    return { ok: true, message: `Sent: ${c.done.join(', ')}.${c.why ? ` (${c.why})` : ''}` };
  },
  /** Send a real email to yourself, written like one the bot sends to an agent, to prove email works. */
  async testEmail() {
    if (!email.ready()) throw new HttpError(409, "Email isn't set up yet: add your Gmail app password (handbook → Email), then restart the bot.");
    const to = email.address();
    const sample = tasks.find((t) => t.status === 'open' && t.kind === 'agents');
    let body = `This is a test from your deal bot.\n\nWhen a client is waiting on something only the agent can answer, the bot sends an email like this from ${to} to the agent, and tells you in Qp Homebase. Every email it sends is also in your Gmail Sent folder and the dashboard Activity log.`;
    let subject = 'Test: your deal bot can send emails';
    if (sample) {
      const m = await within(60_000, draftAgentEmail(sample.chatId, 1, sample.text, packForTask(sample)), null).catch(() => null);
      if (m) {
        subject = `Test (not sent to the agent): ${m.subject}`;
        body = `This is a test. The bot would send the email below to ${m.to} (${m.agent || 'the agent'}) for ${sample.name}. Nothing was sent to them.\n\n----------\n\n${m.body}`;
      }
    }
    await email.send({ to, subject, text: body }).catch((err) => {
      throw new HttpError(409, `Sending failed: ${err.message}`);
    });
    activity.log('system', `✉️ Test email sent to ${to}`);
    return { ok: true, message: `Sent to ${to}. Check your inbox.` };
  },
  async diagnostics() {
    activity.log('system', 'Running diagnostics…');
    const checks = [];
    const add = (area, name, ok, detail, fix = '', action = '') => checks.push({ area, name, ok, detail, fix, action });
    const warn = (area, name, detail, fix = '', action = '') => checks.push({ area, name, ok: 'warn', detail, fix, action });

    const major = Number(process.versions.node.split('.')[0]);
    add('Computer', 'Node.js', major >= 20, `Version ${process.versions.node}`, 'Install Node.js 20 or newer from nodejs.org.');
    try {
      const probe = path.join(here, '.write-test');
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe);
      add('Computer', 'Bot folder can be written to', true, here);
    } catch (err) {
      add('Computer', 'Bot folder can be written to', false, err.message, 'Move the whatsapp-bot folder into your home folder.');
    }
    if (!cloudMode && !hostMode) add('Computer', 'Browser for WhatsApp', !!client.pupBrowser?.connected, client.pupBrowser?.connected ? 'Running' : 'Not running', 'Run: npx puppeteer browsers install chrome — then restart the bot.', 'restart-whatsapp');

    const states = { ready: 'Connected', 'waiting-for-scan': 'Waiting for you to scan the QR code', linking: 'Linking…', starting: 'Starting…', disconnected: 'Disconnected' };
    let waOk = waStatus === 'ready';
    let waDetail = (states[waStatus] || waStatus) + (hostMode && waStatus !== 'ready' && lastHostError ? ` · last problem: ${lastHostError.slice(0, 200)}` : '');
    if (waOk) {
      const st = await client.getState().catch(() => null);
      waOk = st === 'CONNECTED';
      waDetail = waOk ? `Connected as ${client.info?.pushname} (+${client.info?.wid?.user})${cloudMode ? ' · official WhatsApp Business Platform' : ''}` : cloudMode ? client.status().lastError || 'The mailbox hasn\'t answered for a while' : `WhatsApp says: ${st || 'no answer'}`;
    }
    add('WhatsApp', 'Connection', waOk, waDetail, waStatus === 'waiting-for-scan' ? 'Scan the QR code on the Overview tab with WhatsApp Business → Linked devices.' : 'Restart the WhatsApp connection. If it keeps failing, check the phone has internet and the bot is still under Linked devices.', waStatus === 'waiting-for-scan' ? '' : 'restart-whatsapp');
    if (waStatus === 'ready' && !cloudMode) {
      const t0 = Date.now();
      const list = await within(30_000, client.getChats(), null);
      add('WhatsApp', 'Chats loading', !!list, list ? `${list.length} chats (${((Date.now() - t0) / 1000).toFixed(1)}s)` : "WhatsApp is connected but its chat list isn't loading, so messages can't be read", 'Restart the WhatsApp connection (about 30 seconds). If it keeps happening, stop the bot and run: npm run stop-whatsapp -- business, then start the bot again.', 'restart-whatsapp');
    }
    if (waStatus === 'ready') {
      if (cloudMode) add('WhatsApp', 'Alerts to your personal WhatsApp', !!homebaseId, homebaseId ? `+${homebaseId.replace(/@.*/, '')}` : 'Not set', 'Set "cloud": { "ownerNumber": "+44…" } in config.business.json to your personal WhatsApp number, then restart.');
      else add('WhatsApp', `Homebase chat "${config.homebaseChat}"`, !!homebaseId, homebaseId ? 'Found' : 'Not found — alerts go to your "Message yourself" chat', `Create a WhatsApp group called exactly "${config.homebaseChat}" with this number in it, then restart the WhatsApp connection.`, 'restart-whatsapp');
    }

    // The AI that writes replies: a real test question (a few seconds).
    {
      const t0 = Date.now();
      const usingClaude = (config.ai?.provider || 'openai') === 'claude';
      const answer = await askQuick(config).catch((err) => ({ error: err.message }));
      const ok = !answer?.error;
      add('AI (replies and chat)', usingClaude ? 'Claude subscription answering' : 'OpenAI answering', ok, ok ? `Works (${((Date.now() - t0) / 1000).toFixed(1)}s) · ${usingClaude ? `Claude ${config.ai?.claudeModel || 'sonnet'} for replies, ${config.ai?.claudeLightModel || 'haiku'} for small jobs` : `OpenAI ${config.ai?.model || 'gpt-5-mini'}`} · since start: ${aiUsage.claude} Claude, ${aiUsage.openai} OpenAI calls` : answer.error, usingClaude ? (/limit/i.test(answer?.error || '') ? 'Your Claude usage limit is reached; it works again when it resets. Meanwhile OpenAI (cheap model) answers if a key is set.' : 'In Terminal run `claude`, sign in with your Claude account, then type /exit. Then run diagnostics again.') : 'Check the OpenAI key (see the README).');
      if (!usingClaude) {
        const keyOk = (process.env.OPENAI_API_KEY || '').startsWith('sk-');
        if (!keyOk) warn('AI (replies and chat)', 'OpenAI (first choice)', 'No OpenAI key set, so your Claude subscription answers everything', 'Save your OpenAI key (see the README) to use it first.');
        else if (openaiPaused()) warn('AI (replies and chat)', 'OpenAI (first choice)', `Not answering (${(aiUsage.lastError || '').replace(/^OpenAI: /, '').slice(0, 150)}), so your Claude subscription is answering instead`, 'Top up at platform.openai.com → Billing (or replace the key). The bot tries OpenAI again every 30 minutes by itself.');
        else checks.push({ area: 'AI (replies and chat)', name: 'OpenAI (first choice)', ok: true, detail: `Key set · ${config.ai?.model || 'gpt-5-mini'}`, fix: '', action: '' });
        await refreshServices();
        if (config.ai?.claudeFallback === false) warn('AI (replies and chat)', 'Claude subscription (backup)', 'Off: if OpenAI runs out of credit, replies wait', 'Set "ai": { "claudeFallback": true } to use your Claude subscription as the backup.');
        else checks.push({ area: 'AI (replies and chat)', name: 'Claude subscription (backup)', ok: services.claude?.loggedIn ? true : 'warn', detail: services.claude?.loggedIn ? `Ready: takes over straight away if OpenAI runs out of credit (Claude ${config.ai?.claudeModel || 'sonnet'})` : 'Claude Code isn\'t signed in, so there is no backup if OpenAI runs out', fix: services.claude?.loggedIn ? '' : 'In Terminal run `claude`, sign in with your Claude account, then type /exit.', action: '' });
      }
      if (usingClaude) {
        const keyOk = (process.env.OPENAI_API_KEY || '').startsWith('sk-');
        if (config.ai?.openaiFallback === false) warn('AI (replies and chat)', 'Backup if Claude is unavailable', 'Off: if your Claude limit is reached, replies wait until it resets', 'Set "ai": { "openaiFallback": true } and an OpenAI key to have a cheap backup.');
        else checks.push({ area: 'AI (replies and chat)', name: 'Backup if Claude is unavailable', ok: keyOk ? true : 'warn', detail: keyOk ? `OpenAI ${config.ai?.fallbackModel || 'gpt-5-mini'} (only used if Claude can't answer)` : 'None (no OpenAI key): if your Claude limit is reached, replies wait until it resets', fix: '', action: '' });
      }
    }

    await refreshServices();
    add('Claude (deal search)', 'Claude Code installed', services.claude.installed, services.claude.installed ? services.claude.version : 'Not found', 'Run: npm install -g --prefix ~/.local @anthropic-ai/claude-code');
    add('Claude (deal search)', 'Signed in to your Claude account', services.claude.loggedIn, services.claude.loggedIn ? 'Signed in' : 'Not signed in', 'In Terminal run `claude`, sign in with your Claude account, then type /exit.');
    add('Claude (deal search)', 'Deal search switched on', !!config.broker?.enabled, config.broker?.enabled ? `Model: ${config.broker.model || 'default'}` : 'Off', 'Set "broker": { "enabled": true } in config.business.json.');
    const stuck = searchRuns.filter((r) => r.status === 'running' && Date.now() - Date.parse(r.startedAt) > 35 * 60_000);
    if (stuck.length) warn('Claude (deal search)', 'Searches stuck', `${stuck.length} search(es) running for over 35 minutes`, 'Clear them and they will be retried on the client\'s next message.', 'clear-stuck-searches');
    const lastFail = searchRuns.filter((r) => r.status === 'failed' && !/^Interrupted/.test(r.error || '')).at(-1);
    if (lastFail && Date.now() - Date.parse(lastFail.finishedAt) < 24 * 3_600_000) warn('Claude (deal search)', 'Recent search failure', `${lastFail.name}: ${lastFail.error}`, /limit/i.test(lastFail.error) ? 'Your Claude weekly limit was reached. It works again after it resets, or set broker.model to "sonnet" to use less.' : 'Check the error. Use "Run search" on the client to try again.');

    if (homebase.enabled) {
      add('Qp Homebase planner', 'Planner app reachable (CRM)', services.planner.reachable, services.planner.reachable ? services.planner.url : `Can't reach ${services.planner.url}${services.planner.error ? ` — ${services.planner.error}` : ''}`, 'Start Qp Homebase on this Mac (it normally runs at 127.0.0.1:4321). If it is running, the error above says why the bot can\'t use it.');
      if (services.planner.reachable) add('Qp Homebase planner', `"${services.planner.dashboard}" CRM dashboard`, services.planner.linked, services.planner.linked ? `Connected: investors go to its CRM pipeline with follow-ups and activity${services.planner.dashboardFound ? '' : ' (CRM business; no dashboard with this name, which is fine)'}` : 'Not connected', `In Qp Homebase, make sure the CRM dashboard is called "${services.planner.dashboard}" (or set "qpHomebase": { "dashboard": "…" } in the settings to its exact name).`);
    }
    else warn('Qp Homebase planner', 'Planner sync', 'Turned off in the settings');

    const li = linkedin.status();
    if (li.enabled) add('LinkedIn', 'Connected', li.state === 'ready', li.state === 'ready' ? `Signed in${li.me ? ` as ${li.me}` : ''} · last checked ${li.lastPoll ? new Date(li.lastPoll).toLocaleTimeString('en-GB') : 'not yet'}` : li.error || li.state, 'Use "Connect LinkedIn" and sign in in the window that opens.', 'linkedin-connect');
    // The chat (OpenAI) can act on WhatsApp and LinkedIn: check it can actually find people on both.
    {
      const waChats = waStatus === 'ready' && !cloudMode ? await within(20_000, client.getChats(), null) : null;
      add('Connections', 'Chat → WhatsApp', !!waChats, waChats ? `The chat can see ${waChats.filter((c) => !c.isGroup).length} WhatsApp chats and answer, message or update any of them` : "The chat can't reach WhatsApp right now", 'Fix the WhatsApp checks above first, then run diagnostics again.', 'restart-whatsapp');
      if (li.enabled) add('Connections', 'Chat → LinkedIn', li.state === 'ready' && linkedin.known().length > 0, li.state === 'ready' ? `The chat knows ${linkedin.known().length} LinkedIn conversations by name` : "LinkedIn isn't signed in, so the chat can't reach LinkedIn messages", 'Use "Connect LinkedIn" and sign in, then wait a few minutes for it to read your inbox.', 'linkedin-connect');
      add('Connections', 'Replies written by AI', true, aiUsage.lastBy ? `Every reply is written by the AI at the time (last one: ${aiUsage.lastBy}). Each sent message shows "written by …" in the Activity log.` : 'No replies written since the bot started. Each sent message will show "written by …" in the Activity log.');
    }
    {
      const d = drive.status();
      if (d.enabled) {
        if (!d.installed) warn('Google Drive', 'Google Drive app', 'Not found on this Mac, so the bot can\'t make Drive folders', 'Install Google Drive for desktop from google.com/drive/download, sign in with your Google account, then run diagnostics again.');
        else add('Google Drive', 'Google Drive app', !!d.root, d.root ? `Folders are made in My Drive → "${d.folderName}". Set that folder to "Anyone with the link can view" once, so clients can open what the bot sends.` : 'Found, but the folder couldn\'t be made', 'Check the Google Drive app is signed in and running.');
      }
    }
    {
      const es = email.status();
      if (es.enabled && (es.address || es.hasPassword)) {
        const ok = await email.verify().then(() => true, (err) => err.message);
        add('Email', 'Email to agents', ok === true, ok === true ? `Sends from ${es.address}` : ok, 'Check the address in the settings and the app password (handbook → Email), then restart the bot.');
      } else warn('Email', 'Email to agents', 'Not set up: the bot can\'t email agents for you yet', 'See the handbook → Email (about 3 minutes).');
    }
    {
      const en = enquirer.status();
      if (!enquiriesOn()) warn('Enquiries', 'Enquiries on agents\' websites', 'Switched off in your settings (enquiries.enabled)', 'Set "enquiries": { "enabled": true } in your settings file and restart.');
      else if (en.signedIn === true) add('Enquiries', 'Enquiries on agents\' websites', true, 'Signed in to Rightmove: the bot sends enquiries on listings');
      else warn('Enquiries', 'Enquiries on agents\' websites', en.signedIn === false ? 'Not signed in to Rightmove, so it can\'t send enquiries there' : 'Not checked yet', 'Press "Sign in to Rightmove" at the top of this page, sign in in the window that opens, then press "Check sign-in".');
    }
    {
      const dp = dealPro.status();
      if (searchEngine() === 'dealpro' || dp.email || dp.hasPassword) {
        const ok = await dealPro.verify().then(() => true, (err) => err.message);
        add('Deal search', 'Deal Pro account', ok === true, ok === true ? `Signed in as ${dp.email}${searchEngine() === 'dealpro' ? ' (deal searches use Deal Pro)' : ' (switch "Search with" to Deal Pro to use it)'}` : ok, 'Add "dealPro": { "email": "…" } to the settings and DEALPRO_PASSWORD in Terminal (handbook → Deal Pro search), then restart the bot.');
      } else warn('Deal search', 'Deal Pro account', 'Not set up: deal searches use Claude', 'To search with Deal Pro instead, see the handbook → Deal Pro search.');
    }
    add('Settings', 'Your name', !!config.ownerName && config.ownerName !== 'Your name', config.ownerName, 'Set the name the bot writes as (used in replies and on deal packs).', 'set-name');
    add('Settings', 'Learned texting style', !!style.guide, style.guide ? `From ${style.general?.length ?? 0} examples (${style.updatedAt ? new Date(style.updatedAt).toLocaleDateString('en-GB') : ''})` : 'Not learned yet', 'Relearn it from your chats.', 'relearn');
    const overdue = Object.values(schedule).filter((e) => Date.now() - e.dueAt > 5 * 60_000).length;
    if (overdue) warn('Settings', 'Replies running late', `${overdue} replies are overdue`, 'Restart the WhatsApp connection.', 'restart-whatsapp');

    const failed = checks.filter((c) => c.ok === false).length;
    activity.log(failed ? 'error' : 'system', failed ? `Diagnostics: ${failed} problem(s) found` : 'Diagnostics: everything is working');
    return { at: new Date().toISOString(), checks };
  },

  async fix(action, body = {}) {
    if (action === 'set-name') {
      const name = String(body.name || '').trim().slice(0, 60);
      if (!name) throw new HttpError(400, 'Type your name.');
      config.ownerName = name;
      saveConfig();
      activity.log('system', `Your name is now set to ${name}`);
      return { ok: true, message: `Saved: ${name}` };
    }
    if (action === 'check-whatsapp') {
      if (!hostMode) {
        const st = await client.getState().catch(() => null);
        if (st === 'CONNECTED' && waStatus !== 'ready') waStatus = 'ready';
        return { ok: true, message: st === 'CONNECTED' ? 'WhatsApp is connected.' : `WhatsApp says: ${st || 'not connected yet'}.` };
      }
      // 1) Ask the connection directly (the bot may just have missed being told it's connected).
      let r = await client
        .resync()
        .then((st) => (st === 'ready' ? 'connected' : null))
        .catch(async () => {
          // 2) The bot lost its link to the connection: reconnect to it (WhatsApp stays signed in).
          await client.initialize().catch(() => {});
          await new Promise((res) => setTimeout(res, 3000));
          return client.resync().then((st) => (st === 'ready' ? 'connected' : null)).catch(() => null);
        });
      // 3) Look at WhatsApp's own page, and reopen it with the saved login if needed.
      if (!r) r = await client.recheck().catch((err) => `error: ${err.message}`);
      activity.log('system', `Checked whether WhatsApp is signed in: ${r}`);
      return {
        ok: true,
        message:
          r === 'connected' ? 'WhatsApp is connected.'
          : r === 'signed-in' ? "You're signed in: WhatsApp is catching up. It shows as connected within a minute."
          : r === 'reopening' ? 'Reopening WhatsApp with your saved login. If you really are signed in it connects in about a minute, with no QR code. If a QR code appears, the bot isn\'t linked yet.'
          : `Couldn't check: ${r}`,
      };
    }
    if (action === 'link-whatsapp') {
      everLoggedIn = false;
      qrCount = 0;
      waStatus = 'starting';
      startingSince = Date.now();
      activity.log('system', 'Linking WhatsApp: a QR code appears here in a moment');
      if (hostMode) {
        await client.link().catch((err) => activity.log('error', `Couldn't start WhatsApp: ${err.message}`));
        return { ok: true, message: 'Starting WhatsApp: the QR code appears on the Overview in about 30 seconds. Scan it with WhatsApp Business → Linked devices.' };
      }
      client
        .destroy()
        .catch(() => {})
        .then(() => client.initialize())
        .catch((err) => activity.log('error', `Couldn't start WhatsApp: ${err.message}`));
      return { ok: true, message: 'Starting WhatsApp: the QR code appears on the Overview in about 30 seconds. Scan it with WhatsApp Business → Linked devices.' };
    }
    if (action === 'restart-whatsapp') {
      // (With the separate connection, WhatsApp stays linked: restarting never needs a new QR code.)
      if (!everLoggedIn && !hostMode) throw new HttpError(409, 'Scan the QR code first.');
      activity.log('system', 'Restarting the WhatsApp connection…');
      waStatus = 'starting';
      startingSince = Date.now();
      if (hostMode) {
        await client.restartConnection().catch((err) => activity.log('error', `WhatsApp restart failed: ${err.message}`));
        return { ok: true, message: 'Restarting WhatsApp. Give it about 30 seconds.' };
      }
      client
        .destroy()
        .catch(() => {})
        .then(() => client.initialize())
        .catch((err) => activity.log('error', `WhatsApp restart failed: ${err.message}`));
      return { ok: true, message: 'Restarting WhatsApp. Give it about 30 seconds.' };
    }
    if (action === 'clear-stuck-searches') {
      for (const r of searchRuns) if (r.status === 'running') Object.assign(r, { status: 'failed', error: 'Cleared from the dashboard', finishedAt: new Date().toISOString() });
      for (const L of Object.values(leads)) if (L.stage === 'searching') Object.assign(L, { stage: restStage(L), searchedKey: null });
      saveJson(paths.searches, searchRuns);
      saveJson(paths.leads, leads);
      searchChain = Promise.resolve();
      activity.log('system', 'Stuck searches cleared');
      return { ok: true, message: 'Cleared. They run again on the client\'s next message, or use "Run search".' };
    }
    if (action === 'linkedin-connect') return dashboardApi.linkedinConnect();
    if (action === 'run-messages') return dashboardApi.runMessages();
    if (action === 'catch-up') return { ok: true, message: `Catching up on ${(await sweepUnread('catch up', { ownerAsked: true })) || 0} chat(s).` };
    if (action === 'relearn') {
      if (waStatus !== 'ready') throw new HttpError(409, 'WhatsApp must be connected.');
      relearn().catch((err) => activity.log('error', `Relearning failed: ${err.message}`));
      return { ok: true, message: 'Relearning your style from your chats. This takes a few minutes.' };
    }
    throw new HttpError(400, 'Unknown fix');
  },
};

const dashboardPort = config.dashboard?.port ?? (paths.profile === 'business' ? 4322 : 4323);
if (config.dashboard?.enabled !== false) {
  startDashboard({ port: dashboardPort, page: path.join(here, 'dashboard', 'index.html'), bot: dashboardApi, activity });
  if (process.platform === 'darwin' && config.dashboard?.openOnStart !== false && !process.env.NO_OPEN) {
    setTimeout(() => execFile('open', [`http://localhost:${dashboardPort}`], () => {}), 1500);
  }
}

async function shutdown() {
  shuttingDown = true;
  console.log('\nShutting down…');
  if (hostMode) console.log(`WhatsApp stays connected in the background, so restarting or updating doesn't log it out.\nTo stop WhatsApp too: npm run stop-whatsapp${paths.profile === 'default' ? '' : ` -- ${paths.profile}`}`);
  saveStyle(STYLE_PATH, style);
  setTimeout(() => process.exit(0), 5000).unref(); // don't hang if the browser won't close
  await client.destroy().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('Starting WhatsApp… (first start downloads a browser and can take a minute)');
let startTries = 0;
function startWhatsApp() {
  client.initialize().catch((err) => {
    if (/could not find chrome|browser was not found|executable doesn't exist/i.test(err.message)) {
      console.error('\nThe browser the bot needs isn\'t installed yet. Run this, then start the bot again:\n');
      console.error('  npx puppeteer browsers install chrome\n');
      process.exit(1);
    }
    // Anything else: keep the bot (and dashboard) running and try again.
    startTries++;
    waStatus = 'disconnected';
    console.error(`\nCouldn't start WhatsApp (${err.message.split('\n')[0]}). Trying again in 30 seconds…`);
    activity.log('error', `Couldn't start WhatsApp: ${err.message.split('\n')[0]}. Trying again in 30 seconds`);
    if (startTries <= 5) setTimeout(() => client.destroy().catch(() => {}).then(startWhatsApp), 30_000);
  });
}
startWhatsApp();
