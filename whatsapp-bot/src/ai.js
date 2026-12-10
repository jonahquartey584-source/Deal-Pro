// The AI: learning how you text, replying like you, understanding you, and summaries.
import OpenAI from 'openai';

import { spawn } from 'node:child_process';
import os from 'node:os';

// The bot's AI. By default it uses your OpenAI key (a cheap, good model), and the moment OpenAI
// can't answer (out of credit, key rejected, down) the same question goes straight to your Claude
// subscription through Claude Code on this Mac, so replies never stop. Settings: "ai": {
// "provider": "openai" | "claude", "model", "lightModel", "claudeModel", "claudeLightModel",
// "claudeFallback" }. With "provider": "claude" it's the other way round (Claude first, OpenAI backup).
let client;
function getClient() {
  // Reads OPENAI_API_KEY from the environment.
  // One quick retry at most: if OpenAI is out of credit, Claude takes over instead of waiting.
  client ??= new OpenAI({ maxRetries: 1, timeout: 60_000 });
  return client;
}
const hasOpenAIKey = () => (process.env.OPENAI_API_KEY || '').startsWith('sk-');

/** Usage so far (shown on the dashboard): calls per provider since the bot started. */
export const aiUsage = { lastBy: '', claude: 0, openai: 0, claudeFailures: 0, lastError: null, since: new Date().toISOString(), claudeEquivUsd: 0, openaiTokens: 0 };

async function callOpenAI({ model, effort, system, prompt, maxTokens, schema, images = [] }) {
  const response = await getClient().chat.completions.create({
    model,
    max_completion_tokens: maxTokens,
    reasoning_effort: effort,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: images.length ? [{ type: 'text', text: prompt }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] : prompt },
    ],
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema } } } : {}),
  });
  aiUsage.openai++;
  aiUsage.lastBy = `OpenAI ${model}`;
  aiUsage.openaiTokens += response.usage?.total_tokens || 0;
  const message = response.choices[0]?.message;
  if (!message || message.refusal) return null;
  const text = (message.content ?? '').trim();
  if (!text) return null;
  return schema ? JSON.parse(text) : text;
}

/** One answer from Claude (your subscription), with no tools, plugins or settings loaded: just the question. */
function callClaude({ config, model, system, prompt, schema, images = [], timeoutMs = 120_000 }) {
  const bin = config.broker?.claudePath || 'claude';
  // Photos are sent as image blocks, which needs the streaming input format.
  const streaming = images.length > 0;
  const args = ['-p', '--output-format', streaming ? 'stream-json' : 'json', ...(streaming ? ['--verbose', '--input-format', 'stream-json'] : []), '--no-session-persistence', '--model', model, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--system-prompt', system];
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { cwd: os.tmpdir(), env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return reject(err);
    }
    let out = '';
    let errOut = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (errOut += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(err.code === 'ENOENT' ? 'Claude Code is not installed' : err.message));
    });
    child.on('close', () => {
      clearTimeout(timer);
      let res;
      try {
        res = streaming ? out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }).find((e) => e.type === 'result') : JSON.parse(out);
        if (!res) throw new Error('no result');
      } catch {
        return reject(new Error((errOut || out || 'Claude gave no answer').trim().split('\n').slice(-1)[0].slice(0, 300)));
      }
      if (res.is_error) return reject(new Error(String(res.result || res.subtype || 'Claude error').slice(0, 300)));
      aiUsage.claude++;
      aiUsage.lastBy = `Claude ${model}`;
      aiUsage.claudeEquivUsd += Number(res.total_cost_usd) || 0; // pay-as-you-go value (your subscription covers it)
      if (schema) return resolve(res.structured_output ?? (() => { try { return JSON.parse(res.result); } catch { return null; } })());
      resolve(String(res.result ?? '').trim() || null);
    });
    if (streaming) {
      const content = [...images.map((url) => { const m = String(url).match(/^data:(image\/[a-z+]+);base64,(.+)$/); return m ? { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } } : null; }).filter(Boolean), { type: 'text', text: prompt }];
      child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
    } else child.stdin.end(prompt);
  });
}

/**
 * Ask the AI. tier "light" = small jobs (short notes, summaries, matching) on a faster, lighter
 * model; "main" = replies to people and understanding you.
 */
async function ask({ config, system, prompt, maxTokens = 4000, effort, schema, tier = 'main', images = [] }) {
  const ai = config.ai ?? {};
  const provider = (ai.provider || 'openai').toLowerCase();
  if (provider === 'claude') {
    const model = tier === 'light' ? ai.claudeLightModel || 'haiku' : ai.claudeModel || 'sonnet';
    try {
      return await callClaude({ config, model, system, prompt, schema, images });
    } catch (err) {
      aiUsage.claudeFailures++;
      aiUsage.lastError = `Claude: ${err.message}`;
      // Only fall back to OpenAI (cheap model) when Claude can't answer and you've allowed it.
      if (ai.openaiFallback === false || !hasOpenAIKey()) throw err;
      console.error(`Claude couldn't answer (${err.message}); using OpenAI ${ai.fallbackModel || 'gpt-5-mini'} for this one`);
      return callOpenAI({ model: ai.fallbackModel || 'gpt-5-mini', effort: 'low', system, prompt, maxTokens: maxTokens * 4, schema, images });
    }
  }
  // OpenAI first. If it can't answer (out of credit, key rejected, down), the same question goes
  // straight to your Claude subscription, so nobody waits for a reply.
  // tier "chat" = you talking to the bot: the full model, thinking it through (like ChatGPT).
  const options = { effort: effort || (tier === 'chat' ? ai.chatEffort || 'medium' : ai.effort || 'low'), system, prompt, maxTokens: maxTokens * 4, schema, images };
  const main = tier === 'light' ? ai.lightModel || 'gpt-5-mini' : tier === 'chat' ? ai.chatModel || 'gpt-5.5' : ai.model || 'gpt-5-mini';
  const useClaude = async (why) => {
    if (ai.claudeFallback === false) throw new Error(why);
    const model = tier === 'light' ? ai.claudeLightModel || 'haiku' : ai.claudeModel || 'sonnet';
    return callClaude({ config, model, system, prompt, schema, images });
  };
  if (!hasOpenAIKey()) return useClaude('No OpenAI key set');
  if (Date.now() < openaiPausedUntil) return useClaude(aiUsage.lastError || 'OpenAI unavailable');
  try {
    try {
      return await callOpenAI({ model: main, ...options });
    } catch (err) {
      // That model isn't on your OpenAI account: use the usual one rather than leaving OpenAI.
      if (tier === 'chat' && (err?.status === 404 || /model/i.test(err.message)) && !/quota|billing|credit/i.test(err.message)) return await callOpenAI({ model: ai.model || 'gpt-5-mini', ...options });
      throw err;
    }
  } catch (err) {
    aiUsage.openaiFailures = (aiUsage.openaiFailures || 0) + 1;
    aiUsage.lastError = `OpenAI: ${err.message}`;
    // Out of credit / key rejected won't fix itself in a minute: skip OpenAI for 30 minutes (then try again,
    // in case you've topped up). Anything else (a blip) only affects this one question.
    const lasting = err instanceof OpenAI.AuthenticationError || err?.status === 401 || err?.status === 403 || err?.code === 'insufficient_quota' || /quota|billing|credit/i.test(err.message);
    if (lasting) openaiPausedUntil = Date.now() + 30 * 60_000;
    console.error(`OpenAI couldn't answer (${err.message}); using your Claude subscription${lasting ? ' (and for the next 30 minutes)' : ''}`);
    return useClaude(err.message);
  }
}
let openaiPausedUntil = 0;
export const openaiPaused = () => Date.now() < openaiPausedUntil;

/**
 * Pre-NDA photo check: where are any estate agent logos, watermarks, names, phone numbers or web
 * addresses in this photo? Returns [{ x, y, w, h }] as fractions of the width/height (empty if none).
 */
export async function findWatermarks({ config, image }) {
  const schema = {
    type: 'object',
    properties: {
      marks: {
        type: 'array',
        items: { type: 'object', properties: { what: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['what', 'x', 'y', 'w', 'h'], additionalProperties: false },
      },
    },
    required: ['marks'],
    additionalProperties: false,
  };
  const res = await ask({
    config,
    tier: 'light',
    system: 'You check property photos before they are shared with a client who must not find out the estate agent or the exact property.',
    prompt: 'Find every estate agent logo, watermark, company name, phone number, web address, "For sale"/"To let" board text, or house number/street sign visible in this photo. For each, give a box around it as fractions of the image: x and y = top-left corner (0 to 1), w and h = width and height (0 to 1). Be generous: the box must cover the whole mark. If there are none, return an empty list.',
    schema,
    images: [image],
    maxTokens: 800,
  });
  return (res?.marks || []).filter((m) => m.w > 0 && m.h > 0).map((m) => ({ x: Math.max(0, m.x), y: Math.max(0, m.y), w: Math.min(1, m.w), h: Math.min(1, m.h), what: m.what }));
}

/** The full address of each deal, in order, read from the text of a full-details deal pack. */
export async function readDealAddresses({ config, text }) {
  const schema = { type: 'object', properties: { deals: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, address: { type: 'string' } }, required: ['n', 'address'], additionalProperties: false } } }, required: ['deals'], additionalProperties: false };
  const res = await ask({ config, tier: 'light', system: 'You read property deal packs.', prompt: `This is a property deal pack listing several deals in order (Deal 1, Deal 2…). For each deal, give its number and its full address exactly as written (street, town, postcode). If a deal has no address in the text, give its area instead.\n\n${String(text).slice(0, 40000)}`, schema, maxTokens: 1500 });
  return res?.deals || [];
}

/** Who is letting/selling a property, from the text of its listing page: { agent, branch, phone, email }. */
export async function readAgentContact({ config, text }) {
  const schema = { type: 'object', properties: { agent: { type: 'string' }, branch: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' } }, required: ['agent', 'branch', 'phone', 'email'], additionalProperties: false };
  return ask({ config, tier: 'light', system: 'You read property listing pages.', prompt: `From this property listing page, give the estate/letting agent marketing it: agent (company name), branch (town/branch), phone (the branch's UK phone number), email (only if shown). Empty strings for anything not on the page. Never guess.\n\n${String(text).slice(0, 30000)}`, schema, maxTokens: 500 }).catch(() => null);
}

/** An email to the agent marketing a property, from the owner: { subject, body }. */
export async function writeAgentEmail({ config, property, client, extra = '', signature = '' }) {
  const schema = { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'], additionalProperties: false };
  return ask({
    config,
    system: `You write short, polite, professional emails from ${config.ownerName}, a UK property deal sourcer, to estate/letting agents.`,
    prompt: `Write an email to the agent about this property.

PROPERTY: ${property.address || property.area} · ${property.title || ''} · ${property.price || ''}${property.url ? ` · listing: ${property.url}` : ''}
WHO IT'S FOR: you are enquiring on behalf of a client (never name them or give their details). Strategy ${client.strategy || 'not stated'}${client.budget ? `; budget ${client.budget}` : ''}${client.finance ? `; ${client.finance}` : ''}; ${client.notes || ''}
${extra ? `THE OWNER ALSO WANTS TO ASK/SAY: ${extra}\n` : ''}
Open by saying you have a client interested in it (e.g. "I'm acting for a cash buyer…" only if finance says cash). Ask the owner's question first, clearly.
Then ask for what fits the property:
- a BUSINESS or COMMERCIAL property (shop, convenience store, off-licence, newsagent, café, takeaway, unit, any "business for sale"): whether it's a going-concern sale or vacant possession, licences (premises/off-licence) and whether they transfer, the lease (years left, rent, reviews, repairs), weekly takings and accounts, stock and equipment, still available, photos, and a viewing.
- a HOUSE or FLAT: the floorplan, the size of every bedroom in m², all photos, whether it is still available and from when, and when it can be viewed.
Ask only what's relevant; never ask about bedroom sizes for a shop. If the strategy is rent-to-rent / R2HMO / R2SA / company let / social or supported housing, be upfront about it and ask whether the landlord would consent to it (a company let to a professional operator who sublets), because that has to be confirmed before the client can go ahead. If occupancy is relevant, say one adult per bedroom unless the notes say otherwise.
Subject: short, with the street and the listing reference if there is one. Body: plain text, under 150 words, no markdown, British English, end with exactly this signature:
${signature || config.ownerName}`,
    schema,
    maxTokens: 1500,
  });
}

/** Browsing for an enquiry form: which link or button to use next on this page. */
export async function chooseEnquiryStep({ config, goal, url, title, text, options }) {
  const schema = { type: 'object', properties: { index: { type: 'integer', description: 'The number of the link/button to use, or -1 if none gets closer' }, reason: { type: 'string' } }, required: ['index', 'reason'], additionalProperties: false };
  const prompt = `GOAL: ${goal}
PAGE: ${title} (${url})
PAGE TEXT (start): ${String(text).slice(0, 2000)}

LINKS AND BUTTONS:
${options.map((o) => `${o.i}: ${o.text}${o.href ? ` -> ${o.href}` : ' [button]'}`).join('\n')}

Pick the ONE that gets closest to an enquiry/contact form for this property's agent: e.g. "Email agent", "Request details", "Contact agent", "Enquire", "Book a viewing", the agent's or agency's own website, then its "Contact" page. Never pick sign-out, adverts, mortgages, other properties, social media, cookie settings or "report this listing". Answer -1 if nothing fits.`;
  return ask({ config, system: 'You help a browser bot find the enquiry form for a property listing.', prompt, schema, maxTokens: 300, tier: 'light' });
}
/** Values for enquiry-form fields the bot couldn't fill on its own. */
export async function answerFormFields({ config, fields, me, message }) {
  const schema = { type: 'object', properties: { values: { type: 'array', items: { type: 'object', properties: { i: { type: 'integer' }, value: { type: 'string' } }, required: ['i', 'value'], additionalProperties: false } } }, required: ['values'], additionalProperties: false };
  const prompt = `Fill these required fields of a property enquiry form for ${me.name} (a UK property deal sourcer asking on behalf of a client).
Their details: email ${me.email || 'unknown'}, phone ${me.phone || 'unknown'}${me.company ? `, company ${me.company}` : ''}.
The enquiry: ${String(message).slice(0, 600)}
FIELDS:
${fields.map((f) => `${f.i}: ${f.label} (${f.type})${f.options.length ? ` options: ${f.options.join(' | ')}` : ''}`).join('\n')}
For a select, give one of its options exactly. If asked their position, pick investor / other. Never invent personal details you weren't given: leave those out.`;
  const r = await ask({ config, system: 'You fill in web forms accurately.', prompt, schema, maxTokens: 500, tier: 'light' });
  return r?.values || [];
}
/** Which of the questions the bot asked agents an email in the inbox answers. */
export async function matchAgentReply({ config, mail, asks }) {
  const schema = {
    type: 'object',
    properties: {
      match: { type: 'integer', description: 'The number of the question this email answers, or -1 if it is not a reply about any of them' },
      answer: { type: 'string', description: 'What the agent said, as short plain facts (licence, availability, rent, consent, postcode…), else ""' },
    },
    required: ['match', 'answer'],
    additionalProperties: false,
  };
  const prompt = `EMAIL from ${mail.fromName} <${mail.from}>, subject "${mail.subject}":
${String(mail.text).split(/\nOn .{5,80}wrote:|\n-{2,} ?Original/)[0].slice(0, 3000)}

QUESTIONS THE OWNER SENT TO AGENTS:
${asks.map((a, i) => `${i}: to ${a.agent || a.to || a.site} about ${a.address || a.title} (sent ${a.at.slice(0, 10)}): ${a.question}`).join('\n')}

Is this email an agent, landlord or seller replying to one of them (same property, address, agent, or it quotes the question)? Automated notices, newsletters and portal alerts about other properties = -1.`;
  return ask({ config, system: 'You match estate agents\' email replies to the questions they answer.', prompt, schema, maxTokens: 800, tier: 'light' });
}
/** How the bot can do one of your tasks itself. */
const TASK_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['contact_agents', 'send_full_pack', 'search_deals', 'send_photos', 'manual'],
      description: '"contact_agents" = ask the agents/landlords of properties already sent something (licence, availability, photos, postcode, consent, room sizes, viewing…); "send_full_pack" = send the client the full / after-NDA pack or details they are waiting for; "search_deals" = find (more) deals for them, check stock or the network for what they want; "send_photos" = send the client photos of properties already in their pack; "manual" = nothing the bot can do (a call, a meeting, paperwork, money).',
    },
    deals: { type: 'array', items: { type: 'integer' }, description: 'For contact_agents / send_photos: which deal numbers (1-based) in the pack, if the task names some; [] means all of them.' },
    dealHint: { type: 'string', description: 'Words that identify the pack or properties (area, postcode, road, type), else ""' },
    question: { type: 'string', description: 'For contact_agents: exactly what to ask each agent, as plain questions, else ""' },
    why: { type: 'string', description: 'For manual: what the owner has to do and why the bot cannot, in one short sentence. Else ""' },
    cleared: { type: 'boolean', description: 'For send_full_pack / send_photos: true only if the chat shows the client signed the NDA / agreement, or the owner already told them it is being sent (e.g. "I will send the full pack now"). Else false.' },
  },
  required: ['action', 'deals', 'dealHint', 'question', 'why', 'cleared'],
  additionalProperties: false,
};
export async function planTask({ config, task, client, packs = [], history = [] }) {
  const prompt = `${history.length ? `Their chat (latest last):\n${history.map((m) => `${m.fromMe ? 'OWNER' : 'CLIENT'}: ${String(m.text).slice(0, 300)}`).join('\n')}\n\n` : ''}Task for ${config.ownerName}: "${task}"
Client: ${client.name}${client.details ? ` · criteria ${JSON.stringify(client.details)}` : ''}
Deal packs sent to them: ${packs.length ? packs.map((p, i) => `#${i + 1} (${new Date(p.at).toLocaleDateString('en-GB')}): ${(p.deals || []).map((d, j) => `${j + 1}) ${d.title} ${d.area || ''}`).join('; ')}`).join(' | ') : 'none'}
How can the bot do this task itself?`;
  return ask({ config, system: `You turn ${config.ownerName}'s to-do items (a UK property deal sourcer) into one action the bot can take.`, prompt, schema: TASK_PLAN_SCHEMA, maxTokens: 800, tier: 'light' });
}

/** A tiny test question (for diagnostics). */
export const askQuick = (config) => ask({ config, system: 'Answer with the single word OK.', prompt: 'Say OK', tier: 'light' });

/**
 * Study your own messages and write a description of how you text.
 * `samples` is [{ chatName, them, me }]: what they said, then what you replied.
 */
/** From your own replies to clients: the questions they keep asking and how you answer them. */
export async function learnClientAnswers({ config, samples }) {
  const lines = samples.map((s) => `[${s.chatName}]${s.them ? `\nCLIENT: ${s.them}` : ''}\nME: ${s.me}`).join('\n\n');
  const schema = {
    type: 'object',
    properties: { answers: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, answer: { type: 'string' } }, required: ['question', 'answer'], additionalProperties: false } } },
    required: ['answers'],
    additionalProperties: false,
  };
  const res = await ask({
    config,
    system: `You study how ${config.ownerName}, a UK property deal sourcer, answers his clients, so an assistant can answer the same way.`,
    prompt: `Below are real conversations with clients (investors, landlords, agents). Find the questions and situations that come up again and again (fees, commission, how deals work, viewings, NDAs, timelines, what's included, next steps, objections…) and write down how ${config.ownerName} actually answers each one: his real position and facts, in a sentence or two. Only include things he clearly said; never invent figures or promises. Up to 20 items, most common first.\n\n${lines}`,
    schema,
    maxTokens: 6000,
  });
  return res?.answers || [];
}

export async function learnStyle({ config, samples, focus = '' }) {
  const lines = samples
    .map((s) => `[chat with ${s.chatName}]${s.them ? `\nTHEM: ${s.them}` : ''}\nME: ${s.me}`)
    .join('\n\n');

  const system = `You study how one person writes WhatsApp messages so another writer can imitate them perfectly.`;
  const prompt = `Below are real messages written by ME, with the message I was replying to where there was one.

Write a precise style guide for writing exactly like me. Cover, with real examples quoted from the messages:
- message length, and whether I send one message or split thoughts over several
- capital letters, punctuation, full stops, question marks
- spelling, abbreviations, slang, dialect, and words or phrases I use a lot
- emoji: which ones, how often, where
- greetings, sign-offs, how I say yes / no / maybe / later / laughing
- tone, and how it changes between people (family, friends, work, people I don't know well)
- anything I never do

${focus || 'Be specific enough that someone could fool my friends.'}

${lines}`;

  return ask({ config, system, prompt, maxTokens: 8000, effort: 'medium' });
}

/**
 * Standing facts about the deal sourcing business, used in every reply on the business number.
 * Set "businessFacts" in the settings to change them, or to false to switch them off.
 */
export const RENTAL_FACT =
  "We also source rentals: rooms, flats and houses to rent monthly, for someone to live in or for their clients (letting and relocation agents, companies housing staff, people placing tenants), plus rent-to-rent and serviced accommodation stock. Never turn a rental enquiry away or say we only do investment deals. Help them like any other client: find out the area, monthly budget, what they need (rooms or whole property, how many bedrooms, how many people), move-in date and how long for, then say you'll pull some options together. Deal Pro (usedealpro.com) can also search OpenRent, SpareRoom, Rightmove, Zoopla and Gumtree for them, mention it once, naturally.";

export const DEFAULT_BUSINESS_FACTS = [
  'We source property deals of every kind: buy-to-let, HMO, serviced accommodation and rent-to-rent, BRRR, flips, auction and below-market-value, commercial and development, in any location across the UK.',
  "London is our strongest area, because we're based there: best local knowledge and the quickest turnaround. Mention it naturally when it helps, but never turn down another area.",
  "We don't do property viewings. If someone asks for a viewing, say clearly that we don't carry out viewings, and that they (or someone they trust) should view the property themselves.",
  RENTAL_FACT,
  'Clients must always do their own due diligence on top of what we provide (survey, solicitor and legal checks, comparables, rental demand, licensing and planning). Our figures are estimates. Say so whenever a client is weighing up or moving forward with a deal.',
];

/** What Deal Pro is (from usedealpro.com), for chats labelled as Deal Pro prospects. */
export const DEAL_PRO_FACTS = `Deal Pro (usedealpro.com) is ${'${OWNER}'}'s platform for finding and analysing UK property deals:
- Finds any deal, on the market or off it, for any strategy (rent-to-serviced-accommodation, rent-to-rent, buy-to-let, HMO, BRRR, flips, owned SA, lease options, commercial) in any UK location.
- Deal Finder searches Rightmove, Zoopla, OpenRent, SpareRoom, Gumtree, Facebook Marketplace and commercial sites in one go. It's free on every plan.
- Off-market mode (Premium and Max plans) looks for motivated-seller signals: probate, repossessions, auction and unsold lots, cash-only and tired property, landlords letting direct or open to a company let or sublet.
- The AI Deal Analyser analyses any deal, pulls comparables, runs due diligence with sources you can open, and packages the deal so it's ready to share with investors.
- You can start free (2 deal analyses), then subscribe for unlimited analyses. Refer a friend and you both get 3 months half price.
- Results are decision support: users should still verify legal, planning, licensing and financial information themselves.`;

// Jonah's own script for Deal Pro prospects (from his notes). Each step is used once, in order, when the chat gets there.
/** The Deal Pro testimonial form (Google Form: company name, star rating, testimonial, permission to publish). */
export const REVIEW_LINK = 'https://docs.google.com/forms/d/e/1FAIpQLSemCmLSeNBhgpWEVlAzL0MU8fcpoJxc3QSRULeMTRApGGKxYQ/viewform';
export const DEAL_PRO_SCRIPT = [
  { step: 'Opening message (first message to a prospect, or if they ask what it is)', text: "Hey, hope you are well. I just launched a system that helps find any property deal on the market, analyse them, does the numbers and comparables. I've been using it for a while, but only just launched it now. I was wondering if you had time to check it out and give me your honest feedback? Thanks, Jonah" },
  { step: "When they say yes / they'll take a look", text: 'Great, here is the website. There is a video on the website on what we do and a tutorial on how the website works. It is free to use. Please let me know how you get on with the tools. Thanks 🙏 https://usedealpro.com' },
  { step: "When they say they've had a look, are trying it or have signed up (send once, the message after the link)", text: "Deal Pro is free to use, but if you want to see everything it can do, I can give you a free week of the full version. All I'd ask in return is a short testimonial once you've tried it. Want me to set that up for you?" },
  { step: 'If they say yes to the free week: thank them and ask which email they signed up to Deal Pro with (if they have no account yet, ask them to sign up free at usedealpro.com first)', text: "Great, what email did you sign up to Deal Pro with? I'll unlock the full version on your account for a week 🙏" },
  { step: "When they've gone quiet after getting the link (follow-up)", text: 'Hey, just wanted to reach out to ask if you got to check out the new launch and what your thoughts were on it?' },
  { step: 'When they give feedback (good or bad): thank them, respond to what they actually said, then', text: "Thanks so much for taking the time to look at Deal Pro and give me your feedback, it really helps me make it better. If you wanted to carry on using Deal Pro, there's a way to get it at half price: sign in at usedealpro.com, click Refer a friend and share your link with anyone in property who'd find it useful. When they sign up through it and upgrade, you both get your next 3 months at half price." },
  { step: "ONLY once they have used Deal Pro AND told you what they think of it (their feedback / review in this chat; signing up or saying they'll look is not enough): ask them to fill in the testimonial form, after the feedback thank-you (it can go in the same reply). Send this link once only, and never to anyone who hasn't given feedback", text: "Also, if you've got a couple of minutes, it would really help if you left a quick review here: REVIEW_LINK 🙏" },
];

export function dealProScriptText(config) {
  const steps = Array.isArray(config.dealProScript) && config.dealProScript.length ? config.dealProScript : DEAL_PRO_SCRIPT;
  return steps.map((x, i) => `${i + 1}. ${x.step}:\n"${String(x.text).replace(/\bJonah\b/g, config.ownerName || 'Jonah').replace(/REVIEW_LINK|https:\/\/usedealpro\.com\/#review/g, config.reviewLink || REVIEW_LINK)}"`).join('\n');
}

export function businessFacts(config) {
  const fee = config.broker?.sourcingFee ? `\n- HOW THE SOURCING FEE WORKS (explain it simply when they ask how the fee works or what it costs; never negotiate it or agree a different figure: ${config.ownerName || 'the owner'} confirms the exact fee): ${config.broker.sourcingFee}` : '';
  const confirm = config.broker?.enabled ? `\n- EVERY PROPERTY SENT STILL HAS TO BE CONFIRMED FOR THE CLIENT'S STRATEGY. For rent-to-rent (R2R, R2HMO, R2SA, company lets, social/supported housing) the landlord's consent to a company let and subletting has NOT been confirmed yet: tell the client clearly when sending deals and whenever they talk about going ahead, viewing or paying, and say you'll confirm it with the agent/landlord before they commit. Never say a property is approved for their strategy unless that has been confirmed.` : '';
  const intro = config.broker?.introducerFee ? `\n- IF SOMEONE ASKS WHAT COMMISSION THEY GET FOR INTRODUCING A BUYER (or bringing a deal / client): ${config.broker.introducerFee}` : '';
  const reg = config.compliance ? `\n- WHO ${String(config.ownerName || 'the owner').toUpperCase()} IS AND WHAT THE BUSINESS IS REGISTERED WITH (answer exactly this if asked about the company, registration, compliance or credentials; never claim anything else): ${config.compliance}` : '';
  const free = config.about || config.broker?.enabled ? `\n- WHENEVER YOU MENTION DEAL PRO (usedealpro.com), SAY IT'S FREE TO USE (e.g. "it's free to use"), every time you bring it up with anyone. Never imply they have to pay to use it.` : '';
  return baseFacts(config) + fee + intro + confirm + reg + free;
}
function baseFacts(config) {
  if (config.businessFacts === false) return '';
  if (Array.isArray(config.businessFacts)) return config.businessFacts.map((f) => `- ${f}`).join('\n');
  if (typeof config.businessFacts === 'string' && config.businessFacts.trim()) return config.businessFacts.trim();
  // Only the business number (it has a business description or the deal search switched on).
  return config.about || config.broker?.enabled ? DEFAULT_BUSINESS_FACTS.map((f) => `- ${f}`).join('\n') : '';
}

const LEAD_FIELDS = ['lookingFor', 'strategy', 'areas', 'budget', 'timeline', 'finance', 'notes'];

const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['reply', 'hold', 'notify', 'none'], description: '"none" = no reply needed: their latest message only acknowledges or closes the conversation ("ok thanks", "look forward to it", a thumbs up) and nothing is waiting on you.' },
    ownerTask: { type: 'string', description: 'If your reply says something will be done (send photos, floorplans, documents, labelled pictures, check with the agent…), the task for the owner to do, in a few words (e.g. "send Elena the photos labelled with each address"). Otherwise empty.' },
    messages: {
      type: 'array',
      items: { type: 'string' },
      description: 'For "reply": the message(s) to send, in order. Empty for "hold" and "notify".',
    },
    reason: { type: 'string', description: 'For "hold": one short line telling the owner what needs their input. Otherwise empty.' },
    topic: { type: 'string', description: 'For "notify": the name of the matching notify topic, exactly as listed. Otherwise empty.' },
    about: { type: 'string', description: 'For "notify": a few words on what they want, e.g. "a 50/50 JV on an HMO in Leeds". Otherwise empty.' },
    suggestedReply: { type: 'string', description: 'For "notify": a reply the owner could send, written in their style. Otherwise empty.' },
    lead: {
      type: 'object',
      description: 'What this person has said they are looking for: an investment deal to buy, or a rental (rooms/flats/houses to rent, for themselves or their clients). Empty strings for anything not mentioned. For a rental, strategy = "Rental" plus what kind (e.g. "Rental - rooms for clients"), budget = the monthly rent, timeline = move-in date and length of stay, notes = number of people/bedrooms etc. isLead false if they are not looking for any property at all, or if they are the one OFFERING property (see offeringToUs).',
      properties: {
        isLead: { type: 'boolean' },
        offeringToUs: { type: 'boolean', description: 'true if THEY are offering properties or deals to you (an agent, deal sourcer, landlord, or serviced-accommodation / company-let operator telling you about their stock, rents, deposits or takeover terms), rather than looking for property themselves. Then isLead is false.' },
        ...Object.fromEntries(LEAD_FIELDS.map((f) => [f, { type: 'string' }])),
      },
      required: ['isLead', 'offeringToUs', ...LEAD_FIELDS],
      additionalProperties: false,
    },
    role: {
      type: 'string',
      enum: ['investor', 'seeking_investment', 'both', 'other'],
      description: '"investor" = has money and wants deals or to invest; "seeking_investment" = needs an investor, funding, a JV partner or a buyer for their deal or project; "both"; "other" = neither or not clear yet.',
    },
    investorProfile: {
      type: 'object',
      description: 'If they are an investor: what they invest in, from the whole conversation. Empty strings for anything not mentioned.',
      properties: {
        strategies: { type: 'string' },
        areas: { type: 'string' },
        budget: { type: 'string' },
        finance: { type: 'string', description: 'cash, mortgage, bridging…' },
        openToJV: { type: 'string', description: '"yes", "no" or ""' },
        notes: { type: 'string' },
      },
      required: ['strategies', 'areas', 'budget', 'finance', 'openToJV', 'notes'],
      additionalProperties: false,
    },
    seeking: {
      type: 'object',
      description: 'If they need investment: what for, from the whole conversation. Empty strings for anything not mentioned.',
      properties: {
        need: { type: 'string', description: 'What they need, e.g. "£80k to buy and convert a 6-bed HMO"' },
        amount: { type: 'string' },
        strategy: { type: 'string' },
        area: { type: 'string' },
        offering: { type: 'string', description: 'What the investor gets: return, equity split, interest…' },
        timeline: { type: 'string' },
      },
      required: ['need', 'amount', 'strategy', 'area', 'offering', 'timeline'],
      additionalProperties: false,
    },
    introInterest: {
      type: 'string',
      enum: ['none', 'yes', 'no'],
      description: 'Only if you recently offered them an investment opportunity (see WHERE THINGS STAND): "yes" if they want to hear more or be introduced, "no" if they turned it down, otherwise "none".',
    },
    callRequest: {
      type: 'object',
      description: 'Whether their LATEST message(s) ask for a phone/video call or meeting with the owner, or propose/change its time. false if the call was already asked for or agreed earlier in the chat and they are now talking about something else (do NOT repeat "happy to do a call" then: just answer what they said).',
      properties: {
        wants: { type: 'boolean' },
        when: { type: 'string', description: 'The time they suggested, in their words, e.g. "Saturday afternoon". Empty if none.' },
        date: { type: 'string', description: 'That date as YYYY-MM-DD (UK time), worked out from TODAY. Empty if no specific day.' },
        time: { type: 'string', description: 'Start time as HH:MM 24-hour. Empty if no specific time.' },
        minutes: { type: 'integer', description: 'Length in minutes (30 if not said).' },
      },
      required: ['wants', 'when', 'date', 'time', 'minutes'],
      additionalProperties: false,
    },
    trialAccepted: {
      type: 'boolean',
      description: 'Only for Deal Pro prospects: true if in their LATEST message(s) they accepted the offer of a free week of the full version of Deal Pro (in return for a testimonial). Otherwise false.',
    },
    trialEmail: {
      type: 'string',
      description: 'Only for Deal Pro prospects: the email address they gave for their Deal Pro account (for the free week), exactly as written. Otherwise "".',
    },
    dealProInterest: {
      type: 'string',
      enum: ['none', 'curious', 'trying', 'signed_up', 'gave_feedback', 'not_interested'],
      description: 'Only for Deal Pro prospects: where they are with Deal Pro. "trying" = says they will try it or are signing up; "signed_up" = says they have an account; "gave_feedback" = they have actually USED Deal Pro and, in this chat, told you what they think of it (their review / feedback, good or bad). Saying they will look, signed up, or asking a question is NOT feedback. Otherwise "none".',
    },
    isDealSourcing: {
      type: 'boolean',
      description: 'true if this conversation is about property in any way: deals, investing, deal sourcing, rentals or finding a landlord, rent-to-rent, serviced accommodation, buying or selling property, property questions. false only for things unrelated to property (personal chat, other businesses, spam).',
    },
    dealIntent: {
      type: 'string',
      enum: ['none', 'more', 'proceed'],
      description: '"proceed" when they say they want to go ahead with a deal you sent (view it, reserve it, get the full details, pay the fee, next steps). "more" when they ask for more or different deals. Otherwise "none".',
    },
    proceedWith: { type: 'string', description: 'For "proceed": which deal they want, in a few words. Otherwise empty.' },
    contract: {
      type: 'string',
      enum: ['none', 'they_sent', 'time_to_send'],
      description: 'Contracts and paperwork (NDA, sourcing agreement, reservation or deal agreement, heads of terms, tenancy / management agreement, invoice for the fee). "they_sent": in their LATEST message(s) they sent or shared one (a document, a signing link like DocuSign, or "I\'ve signed it / sent it over"). "time_to_send": in their LATEST message(s) they asked for one, agreed terms, said they want to go ahead or reserve, or are clearly ready for the paperwork, so the owner should send it now. Otherwise "none" (including when it was already dealt with earlier in the chat).',
    },
    booking: {
      type: 'object',
      description: 'Anything with a date that has been BOOKED or AGREED in this conversation (by either side, including what ME said): a call, video call, meeting, viewing, or other event (completion, exchange, deadline). Only when a specific day is agreed; kind "none" otherwise. Use the latest agreed time if it was moved.',
      properties: {
        kind: { type: 'string', enum: ['none', 'call', 'meeting', 'viewing', 'event'] },
        title: { type: 'string', description: 'Short title, e.g. "Viewing: 3-bed HMO, Coventry CV1" or "Call with Raul about BRRR deals". Empty for none.' },
        date: { type: 'string', description: 'YYYY-MM-DD (UK time), worked out from TODAY. Empty for none.' },
        time: { type: 'string', description: 'HH:MM 24-hour, empty if no time was agreed.' },
        minutes: { type: 'integer', description: 'Length in minutes (30 if not said).' },
        place: { type: 'string', description: 'Address, area, "phone", "Zoom" etc. if said. Otherwise empty.' },
      },
      required: ['kind', 'title', 'date', 'time', 'minutes', 'place'],
      additionalProperties: false,
    },
    contractAbout: { type: 'string', description: 'For they_sent / time_to_send: which document and for what, in a few words (e.g. "signed NDA for the Coventry HMO", "wants the sourcing agreement for deal 2"). Otherwise empty.' },
  },
  required: ['action', 'ownerTask', 'messages', 'reason', 'topic', 'about', 'suggestedReply', 'lead', 'role', 'investorProfile', 'seeking', 'introInterest', 'callRequest', 'trialAccepted', 'trialEmail', 'dealProInterest', 'isDealSourcing', 'dealIntent', 'proceedWith', 'contract', 'contractAbout', 'booking'],
  additionalProperties: false,
};

export { LEAD_FIELDS };

/**
 * Decide what to do with the latest message in a chat, written in the owner's style.
 * Returns { action: "reply" | "hold" | "notify", messages, reason, topic, about, suggestedReply, lead }.
 */
export async function replyAsOwner({ config, styleGuide, contactName, contactExamples, generalExamples, history, dealContext = '', dealProProspect = false, channel = 'whatsapp', memory = '' }) {
  const transcript = history.map((m) => `${m.fromMe ? 'ME' : 'THEM'}: ${m.text}`).join('\n');
  const examples = (list) => list.map((s) => `${s.them ? `THEM: ${s.them}\n` : ''}ME: ${s.me}`).join('\n---\n');
  const notifyTopics = config.notifyTopics ?? [];

  const system = `You are ${config.ownerName}, replying to your own ${channel === 'linkedin' ? 'LinkedIn messages (keep it a touch more polished than WhatsApp, but still you; no long essays)' : 'WhatsApp messages'}. The other person must not be able to tell it isn't really you.
${config.about ? `\nABOUT ${config.ownerName.toUpperCase()} AND WHAT THEY WANT FROM THESE CHATS:\n${config.about}\n` : ''}${businessFacts(config) ? `\nFACTS ABOUT THE BUSINESS (always true, never contradict them):\n${businessFacts(config)}\n` : ''}${dealProProspect ? `
THIS PERSON IS A DEAL PRO PROSPECT. Your goal in this chat is to get them using Deal Pro, by being genuinely helpful. Deal Pro is FREE TO USE for everyone: say so whenever you mention it.
${(config.dealProFacts || DEAL_PRO_FACTS).replace('${OWNER}', config.ownerName)}
${config.ownerName.toUpperCase()}'S SCRIPT FOR DEAL PRO PROSPECTS (these are ${config.ownerName}'s own words: use them, follow the steps in order):
${dealProScriptText(config)}
Using the script: work out from the chat which step they're at and send THAT step, keeping ${config.ownerName}'s wording almost word for word (only small changes so it fits: their name, what they just said, dropping "Thanks, ${config.ownerName}" sign-offs if you've been chatting back and forth). Never send a step ME already sent in this chat, never skip ahead (no half-price/referral message before they've given feedback), and never send two steps at once (the only exception: the feedback thank-you and the review link can go together once they've tried it). The free-week offer is made once only: if ME already offered it, don't offer it again; if they said no, don't push it. Never say the free week is already active: ${config.ownerName} switches it on themselves, so say you'll set it up. When someone on the free week gives feedback, the review link is their testimonial. Ask for the review once only: if ME already sent the review link in this chat, don't send it again. The script messages are longer than your usual texts: that's fine, the short-message rule doesn't apply to them. If they ask a question, answer it first in a short line, then carry on with the script where it fits.
Beyond the script: answer their questions accurately and simply, relate it to what they're trying to do (their strategy, area, budget), and suggest they try it free at usedealpro.com. NEVER offer a call, a walkthrough, a demo or a meeting, and never suggest days or times: they don't need one, because the website has a video on what Deal Pro does and a step-by-step tutorial on how it works (on the home page at usedealpro.com). If they're stuck or ask how something works, point them to the tutorial. Only if they insist on speaking to ${config.ownerName} after that, use action "notify" so ${config.ownerName} can decide. Follow up naturally if they went quiet, but never be pushy or spammy. Never invent features, prices or results that aren't listed above. If they ask something you don't know (exact prices, a feature not listed), say you'll check, or point them to usedealpro.com. Set "dealProInterest" to where they are.
` : ''}
HOW ${config.ownerName.toUpperCase()} TEXTS:
${styleGuide || '(No style guide yet. Copy the style of the ME messages below as closely as you can.)'}

Rules for writing:
- Copy the style exactly: same length, same capitalisation, same punctuation (or lack of it), same slang, same emoji habits. If ME never uses full stops, you don't either.
- Talk to this person the way ME talks to them in the examples, not the way you'd talk to anyone else.
- If ME usually splits a reply into several short messages, return several; otherwise return one.
- Never sound like an assistant. No "Sure!", "Certainly", "I hope this helps", no explaining.
- Keep it SHORT and human, like a busy person texting from their phone: usually ONE message, at most two. Each message under about 25 words, except when you're actually solving their property problem (finance, refurb, licensing, planning, numbers, next steps), where up to about 60 words is fine, still in texting style. Ask ONE question at a time, never a list of questions. Don't repeat back what they said, don't over-thank, don't summarise. Don't re-ask anything they've already answered in the chat.
- Never use the long dash "—", bullet points, "Quick Q", "Quick question", "Perfect, thanks for that", "Just to confirm", "I hope this helps" or anything that sounds like a customer-service bot.
- Emojis: use them the way ME really does, which is far less than you think. Most messages have none. At most one emoji in the whole reply, never the same emoji ME used in the last few messages of this chat, and never one stuck on the end of every sentence. When unsure, leave it out.
- Vary how you start and phrase things; don't repeat openers ("Ah okay", "Nice one") ME already used in this chat.
${notifyTopics.length ? `
Do NOT reply (action "notify") when the conversation is about any of these. ${config.ownerName} answers these personally:
${notifyTopics.map((t) => `- "${t.name}": ${t.description}`).join('\n')}
For "notify", fill in topic, about${notifyTopics.some((t) => t.suggestReply) ? ', and suggestedReply (what ' + config.ownerName + ' could send, in their style)' : ''}.
` : ''}
Hold instead of replying (action "hold") when the message needs the real ${config.ownerName}:
${(config.holdFor ?? []).map((h) => `- ${h}`).join('\n')}
- anything you'd have to guess or make up: facts about your life, where you are, your plans, what you think about something you haven't discussed before
- anything where a wrong answer would cause a problem
(Someone wanting to go ahead with a deal you sent is NOT a reason to hold: reply warmly that you'll send over the next steps, the NDA and the full details shortly, and set dealIntent "proceed" so ${config.ownerName} is alerted. You can explain how the sourcing fee works (see the facts), but never negotiate or agree a price, fee or terms yourself.)
(Questions about how the sourcing fee works, or what commission someone gets for introducing a buyer, are NOT a reason to hold: answer them from the facts and from how the owner answered before. Only hold if they try to negotiate a different figure. A question the owner has already answered (see the memory below) is never a reason to hold.)
${businessFacts(config) ? '(A request for a viewing is NOT a reason to hold: answer it straight away using the facts about the business. Same for questions about locations: we cover anywhere.)\n' : ''}
NEVER say you have done something you cannot do from this chat yourself: added someone to a group, contacted or emailed a landlord or agent, booked a viewing, checked a licence, sent a document. Say that ${config.ownerName} will do it, and put it in ownerTask. Never repeat a sentence you have already sent in this chat (e.g. "happy to do a call, I'll confirm the time shortly"): if it was said, move on. Answer EXACTLY what they asked, using what you know (deal packs, the photos you sent and which property each belongs to): e.g. "which one is this for?" about photos = say which property, by deal number and area. Don't send or offer more than they asked for.
NEVER promise something will be done "now", "today" or "by end of day", and never repeat a promise already made in this chat: you can't send files later yourself. If they ask for something (more photos, labels, floorplans, documents), say briefly that ${config.ownerName} will get it over to them, and put the task in ownerTask. If they only acknowledge ("okay, look forward to it"), use action "none".
Otherwise reply (action "reply").${config.about ? '' : ' Small talk, banter, thanks, acknowledgements, and questions already answered in the conversation can all be replied to.'}
${config.problemSolver !== false ? `
BE A PROBLEM SOLVER. When they bring a problem or a question, try to actually solve it, like an experienced UK property professional would: finance and mortgages, bridging, refurbishment costs and timelines, HMO licensing and Article 4, planning, leases, stamp duty, yields and numbers, finding tenants or buyers, legal steps, strategy. Give clear, practical, correct next steps in ${config.ownerName}'s texting style (short, not an essay). Ask a quick question if you need one detail to help properly. Never invent facts, figures or specific companies; say what to check. If what they need is a person (an investor, funding, a JV partner, a buyer), say you might know someone and you'll check: never name anyone or share anyone's details.` : ''}

CALLS: if they want a call or meeting, fill in "callRequest" (work out the date from TODAY below). ${config.ownerName} confirms every call personally, so your reply (action "reply") is a DRAFT ${config.ownerName} approves: if they gave a day and time, confirm it naturally ("Saturday at 2pm works, speak then"); if not, ask what day and time suit them. Never confirm a call without it being approved.
TODAY: ${new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })} (UK time).

${memory ? `${memory}\n\n` : ''}Always fill in "lead" with what this person has told you across the whole conversation about the property they want, and "role", "investorProfile" and "seeking" with what they've told you about investing or needing investment.${dealContext ? `\n\nWHERE THINGS STAND WITH THIS PERSON:\n${dealContext}` : ''}`;

  const prompt = `${contactExamples.length ? `How ME usually texts ${contactName}:\n${examples(contactExamples)}\n\n` : ''}More examples of how ME texts other people:
${examples(generalExamples)}

CURRENT CONVERSATION WITH ${contactName} (latest last):
${transcript}

Decide what ME does with the latest message(s) from THEM.`;

  // Replies to clients think it through a little (cheap model, medium effort), so they follow the conversation.
  return ask({ config, system, prompt, schema: REPLY_SCHEMA, maxTokens: 4000, effort: config.ai?.replyEffort || 'medium' });
}

/** Summarise a batch of messages into a short digest for the owner. */
export async function summarise({ config, items }) {
  const lines = items.map((i) => `[${i.time}] ${i.contactName}: ${i.text}`).join('\n');
  const system = `You summarise ${config.ownerName}'s WhatsApp messages for them. Group by person, put anything urgent or needing a reply first, and keep it brief. Plain text, no markdown headers.`;
  return ask({ config, system, prompt: `Messages:\n\n${lines}`, tier: 'light' });
}

/** One short message in the owner's style, e.g. the note that goes with a deal pack. */
export async function writeAsOwner({ config, styleGuide, contactName, history, instruction }) {
  const transcript = history.map((m) => `${m.fromMe ? 'ME' : 'THEM'}: ${m.text}`).join('\n');
  const system = `You are ${config.ownerName}, writing one WhatsApp message to ${contactName}. Write exactly like ${config.ownerName} texts (length, capitals, punctuation, slang, emoji). Reply with the message text only.
${config.about ? `\nABOUT ${config.ownerName.toUpperCase()}:\n${config.about}\n` : ''}${businessFacts(config) ? `\nFACTS ABOUT THE BUSINESS:\n${businessFacts(config)}\n` : ''}
HOW ${config.ownerName.toUpperCase()} TEXTS:
${styleGuide || '(Copy the style of the ME messages in the conversation.)'}`;
  const prompt = `Conversation so far (latest last):\n${transcript}\n\nWrite the next message from ME: ${instruction}`;
  return ask({ config, system, prompt, maxTokens: 1000, tier: 'light' });
}

const MATCH_SCHEMA = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          investorId: { type: 'string' },
          score: { type: 'integer', description: '0-100: how well this investor fits this need' },
          reason: { type: 'string', description: 'One sentence: why they fit (strategy, area, budget, finance, JV).' },
        },
        required: ['investorId', 'score', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['matches'],
  additionalProperties: false,
};

/** Rank the owner's investors against one person's need. Returns [{ investorId, score, reason }]. */
export async function matchInvestors({ config, seeker, investors }) {
  if (!investors.length) return [];
  const system = `You match people who need investment with investors from ${config.ownerName}'s own network, for UK property deals. Be strict: a good match fits the strategy, the area (or the investor is open to anywhere), the amount (within their budget) and the finance type. Only return investors scoring 50 or more, best first. Never invent anything about an investor.`;
  const prompt = `NEEDS INVESTMENT:\n${JSON.stringify(seeker)}\n\nINVESTORS:\n${investors.map((i) => JSON.stringify(i)).join('\n')}`;
  const res = await ask({ config, system, prompt, schema: MATCH_SCHEMA, maxTokens: 3000, tier: 'light' });
  return (res?.matches ?? []).filter((m) => investors.some((i) => i.id === m.investorId));
}

const PERSON_SCHEMA = {
  type: 'object',
  properties: {
    role: { type: 'string', enum: ['investor', 'seeking_investment', 'both', 'other'] },
    investorProfile: REPLY_SCHEMA.properties.investorProfile,
    seeking: REPLY_SCHEMA.properties.seeking,
    summary: { type: 'string', description: 'One line: who they are to the owner, e.g. "Cash HMO investor in Leeds, up to £200k".' },
  },
  required: ['role', 'investorProfile', 'seeking', 'summary'],
  additionalProperties: false,
};

/** Read one chat and work out whether this person is an investor or needs investment. */
const STAGE_REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    why: { type: 'string', description: 'One or two plain sentences: what is really going on with this client right now, from the chat, and why the owner moved them (e.g. "Said she wants to proceed, but no deal has been sent yet: she is still waiting for options").' },
    hasDeal: { type: 'boolean', description: 'True only if a specific property/deal has actually been sent to them and they chose it.' },
    needsSearch: { type: 'boolean', description: 'True if they still need deals found (none sent yet, or they asked for more/different ones, or what they want changed).' },
    criteria: {
      type: 'object',
      description: 'What they want, from the WHOLE chat (fill in anything said; keep earlier values unless they changed). Empty strings if not said.',
      properties: { strategy: { type: 'string' }, areas: { type: 'string' }, budget: { type: 'string' }, finance: { type: 'string' }, timeline: { type: 'string' }, lookingFor: { type: 'string' }, notes: { type: 'string' } },
      required: ['strategy', 'areas', 'budget', 'finance', 'timeline', 'lookingFor', 'notes'],
      additionalProperties: false,
    },
    nextStep: { type: 'string', description: 'The one next thing to do for this client, in a few words (e.g. "search for SA lease options in Brighton and York").' },
  },
  required: ['why', 'hasDeal', 'needsSearch', 'criteria', 'nextStep'],
  additionalProperties: false,
};

/** The owner moved a client to another pipeline stage: read the chat to see why, what they want, and whether deals still need finding. */
export async function reviewStage({ config, contactName, history, from, to, details = {}, packs = [] }) {
  const transcript = history.map((m) => `${m.fromMe ? config.ownerName.toUpperCase() : 'THEM'}: ${m.text}`).join('\n');
  const system = `You help ${config.ownerName}, a UK property deal sourcer, run their client pipeline. ${config.ownerName} has just moved a client from the "${from}" stage to "${to}" by hand. Read the whole chat and work out why, what the client wants, and whether deals still need to be found for them. Only use what the chat says; never invent criteria.`;
  const prompt = `Client: ${contactName}\nCriteria on record: ${JSON.stringify(details)}\nDeal packs already sent: ${packs.length ? packs.map((p, i) => `#${i + 1} (${new Date(p.at).toLocaleDateString('en-GB')}): ${(p.deals || []).map((d) => `${d.title}, ${d.area}, ${d.price}`).join('; ')}`).join(' | ') : 'none'}\n\nChat (oldest first):\n${transcript}`;
  return ask({ config, system, prompt, schema: STAGE_REVIEW_SCHEMA, maxTokens: 2500, tier: 'main' });
}

const WAITING_SCHEMA = {
  type: 'object',
  properties: {
    waiting: { type: 'boolean', description: 'true if the client is waiting on something from the owner that has NOT been delivered yet in the chat' },
    waitingFor: {
      type: 'string',
      enum: ['deals', 'more_deals', 'full_details', 'photos', 'documents', 'agent_check', 'answer', 'nothing'],
      description: '"deals" = they gave their criteria and are waiting for properties / a deal pack and none has been sent (or the one sent was for different criteria); "more_deals" = they saw a pack and asked for more or different options; "full_details" = they want the full pack / addresses / listing / comps sent (often to an email) after seeing the pre-NDA pack; "photos" = they asked for photos in general, not of one specific property they were sent (for one specific property use agent_check); "documents" = a contract, agreement or other paperwork; "agent_check" = the client is waiting for something about a SPECIFIC property they were sent that only the agent or landlord can give: photos, the full postcode/address, a floorplan, whether it is still available, landlord consent (SA / company let / HMO), going direct to the landlord, a viewing, or anything the owner said they would check with the agent (an off-licence, vacancy…). Use agent_check for these even if the owner never promised to ask; "answer" = only an unanswered question; "nothing" = not waiting.',
    },
    since: { type: 'string', description: 'Their message that shows they are waiting, quoted briefly (e.g. "Any luck?")' },
    promised: { type: 'string', description: 'What the owner said they would send or do, if anything (short), else ""' },
    email: { type: 'string', description: 'An email address they asked for it to be sent to, else ""' },
    dealHint: { type: 'string', description: 'For agent_check: the property it is about, in the words used in the chat (area, postcode, road, type), e.g. "Denton M34 convenience store", else ""' },
    question: { type: 'string', description: 'For agent_check: exactly what to ask the agent, as a short plain question covering everything the client asked, e.g. "Does the shop have an off-licence, and is it sold with vacant possession?" or "Could you send all the photos and the full postcode, and would the landlord consider a company let for serviced accommodation?". If the client asked to go direct to the landlord, ask politely whether the landlord manages it themselves or would speak with us; never ask the agent to cut themselves out. Else ""' },
    summary: { type: 'string', description: 'One short sentence for the owner: who is waiting for what, and since when' },
  },
  required: ['waiting', 'waitingFor', 'since', 'promised', 'email', 'dealHint', 'question', 'summary'],
  additionalProperties: false,
};

/** Is this client waiting on us for something (deals, the full pack, photos…) that hasn't been sent? */
export async function waitingOnUs({ config, contactName, history, details = {}, packs = [] }) {
  const transcript = history.map((m) => `${m.fromMe ? config.ownerName.toUpperCase() : 'THEM'}: ${m.text}`).join('\n');
  const system = `You help ${config.ownerName}, a UK property deal sourcer, keep on top of their clients. Read the chat and decide whether the client is still WAITING on ${config.ownerName} for something that hasn't been delivered yet: deals/a deal pack, more deals, the full details of a deal (addresses, listing, comps, the full pack, often to an email), photos, documents, or just an answer. Look at the END of the chat: a chaser like "any luck?", "any update?", "haven't received it" means they're waiting. If ${config.ownerName} has already sent what was asked for (a file/pack/photos/email shown in the chat) and they haven't asked again, they're not waiting. If the last word is a polite sign-off with nothing outstanding, they're not waiting. Never invent anything not in the chat.`;
  const prompt = `Client: ${contactName}\nCriteria on record: ${JSON.stringify(details)}\nDeal packs already sent: ${packs.length ? packs.map((p, i) => `#${i + 1} (${new Date(p.at).toLocaleDateString('en-GB')}): ${(p.deals || []).map((d) => d.title).join('; ')}`).join(' | ') : 'none'}\n\nChat (oldest first):\n${transcript}`;
  return ask({ config, system, prompt, schema: WAITING_SCHEMA, maxTokens: 1500, tier: 'light' });
}

export async function readPerson({ config, contactName, history }) {
  const transcript = history.map((m) => `${m.fromMe ? config.ownerName.toUpperCase() : 'THEM'}: ${m.text}`).join('\n');
  const system = `You read ${config.ownerName}'s WhatsApp chats (${config.ownerName} is a UK property deal sourcer) and note who each person is in their property network: an investor (has money, wants deals), someone seeking investment (needs funding, a JV partner or a buyer), both, or other. Only use what the chat says.`;
  return ask({ config, system, prompt: `Chat with ${contactName}:\n${transcript}`, schema: PERSON_SCHEMA, maxTokens: 2000, tier: 'light' });
}

/**
 * A Facebook group post: you have leads to great property deals of every strategy and area,
 * adapted to the kind of group and its rules, ending with your WhatsApp number. Fresh wording
 * every time (repeated identical posts get flagged as spam).
 */
export async function writeGroupPost({ config, styleGuide, group, typeInfo, contactNumber, previous = [] }) {
  const system = `You write Facebook group posts for ${config.ownerName}, a UK property deal sourcer looking for investors. Write in ${config.ownerName}'s own voice (first person), like a real member of the group posting, not an advert or a bot: warm, confident, specific, no hype, no ALL CAPS, at most 3 emojis, no hashtags unless the group uses them.
${styleGuide ? `\nHow ${config.ownerName} writes (match the tone, but this is a Facebook post so full sentences are fine):\n${String(styleGuide).slice(0, 1500)}\n` : ''}
The message: ${config.ownerName} has leads to great property deals across all strategies (BTL, HMO, SA/R2R, BRRR, flips, auctions, commercial) and all UK locations, and wants to hear from investors looking for deals. Invite people to message on WhatsApp with what they're looking for (strategy, area, budget).
Rules:
- Adapt it to THIS group: lead with the angle that matters to its members, and use its language.
- Follow the group's own rules if given (e.g. if promotion must be soft, keep it soft; if links aren't allowed, don't use any).
- 60-140 words. Never promise returns, guaranteed yields or specific figures you weren't given. Never invent testimonials or deals.
- Different wording, opening and structure from the previous posts listed.
- End with exactly this line on its own: ${contactNumber}`;
  const prompt = `GROUP: ${group.name}
TYPE: ${typeInfo.label} — focus on ${typeInfo.angle}
${group.area ? `AREA: ${group.area}\n` : ''}${group.rules ? `GROUP RULES: ${group.rules}\n` : ''}${previous.length ? `\nPREVIOUS POSTS IN THIS GROUP (don't repeat them):\n${previous.map((p) => `---\n${p}`).join('\n')}\n` : ''}
Write the post. Reply with the post text only.`;
  const text = await ask({ config, system, prompt, maxTokens: 1500, effort: 'low' });
  if (!text) return null;
  return withNumberLast(text, contactNumber);
}

/** Drop any line that already has the number in it, then put the number on the last line. */
export function withNumberLast(text, contactNumber) {
  const digits = String(contactNumber).replace(/\D/g, '').slice(-9);
  const body = String(text)
    .split('\n')
    .filter((line) => !(digits && line.replace(/\D/g, '').includes(digits)))
    .join('\n')
    .trim();
  return `${body}\n\n${contactNumber}`;
}


// A whole emoji: with its skin tone (👍🏽), variation mark and joined parts (👨‍👩‍👧), so none is ever cut in half.
const EMOJI = /\p{Extended_Pictographic}\p{Emoji_Modifier}?(?:\uFE0F|\u200D\p{Extended_Pictographic}\p{Emoji_Modifier}?)*/gu;
const emojisIn = (t) => String(t || '').match(EMOJI) ?? [];

/**
 * Makes emoji use look human: removes any emoji the owner already used in their last few messages
 * in this chat, and keeps at most one emoji across the whole answer.
 */
export function tidyEmoji(messages, recentMine = []) {
  const used = new Set(recentMine.flatMap(emojisIn));
  let kept = 0;
  return messages
    .map((m) =>
      String(m)
        .replace(EMOJI, (e) => (used.has(e) || kept >= 1 ? '' : (kept++, e)))
        .replace(/\p{Emoji_Modifier}/gu, '') // no skin-tone emojis at all (they can show as a coloured square)
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,!?])/g, '$1')
        .trim(),
    )
    .filter(Boolean);
}

const CONTROL_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'What to say back to the owner: short, plain, friendly. Say what you did, or answer their question from the state given.' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['pause', 'resume', 'catch_up', 'follow_through', 'answer_chat', 'send_full_details', 'send_attached_photos', 'send_property_photos', 'remember', 'forget', 'include', 'exclude', 'block', 'unblock', 'approve', 'skip', 'reply_alert', 'done', 'message_person', 'search_deals', 'set_stage', 'voice_note', 'drive_folder', 'add_task', 'delete_sent', 'email_agents', 'send_email', 'relearn', 'digest', 'status', 'set_name'],
          },
          n: { type: 'integer', description: 'Alert / draft number, for approve, skip, reply_alert, done. 0 if not needed.' },
          person: { type: 'string', description: 'Name or number of the person, for include, exclude, block, unblock, message_person, search_deals. Empty if not needed.' },
          text: { type: 'string', description: 'reply_alert: the exact words to send. message_person: what the owner wants said (exact words if they gave them, otherwise the gist). set_name: the name. set_stage: the stage key (new, searching, sent, nodeals, ready or agreement). voice_note: what the voice note says. Otherwise empty.' },
          exact: { type: 'boolean', description: 'message_person: true if text is the exact wording to send, false if it should be written in the owner\'s style.' },
          label: { type: 'string', enum: ['none', 'number', 'address'], description: 'send_property_photos: caption each property\'s photos with its deal number and area ("number"), or with its full address ("address", only if the owner asks for addresses). "none" otherwise.' },
        },
        required: ['type', 'n', 'person', 'text', 'exact', 'label'],
        additionalProperties: false,
      },
    },
  },
  required: ['reply', 'actions'],
  additionalProperties: false,
};

/**
 * The owner texting the bot in plain English in Qp Homebase ("pause for an hour", "reply to
 * everyone you missed", "send Elena's draft", "who's waiting on me?"). Returns { reply, actions }.
 */
export async function controlAssistant({ config, message, quoted, state, history = '', images = [] }) {
  const system = `You are the assistant inside ${config.ownerName}'s WhatsApp and LinkedIn bot. ${config.ownerName} talks to you in the "${config.homebaseChat || 'Qp Homebase'}" WhatsApp group in plain English. Work out what they want, choose the actions to do it, and write a short reply.

What the actions do:
- pause / resume: stop / restart all automatic replies. "resume" also catches up on anything missed.
- answer_chat: make the bot open that person's chat, read the conversation and reply to their latest message(s) right now, in the owner's style ("respond to Mei", "reply to +44 7404 942574", "answer the unknown user"). One action per person. "person" = their name or number exactly as the owner wrote it.
- send_attached_photos: send the photo(s) the owner attached to this message to "person" (text = an optional caption, exact words). ONLY when the owner clearly says to send the attached photo(s) to someone. A screenshot of a chat is the owner showing you something: NEVER send it to anyone.
- send_property_photos: send "person" the photos of the properties from their latest deal pack (n = deal number if they name one, else 0), with a short note in the owner's style. label = "address" to caption each property's photos with its address ("labelled by address"), "number" for deal number and area, else "none".
- remember: save something to always keep in mind. person = who it's about (empty for a general rule, e.g. "always mention Deal Pro to agents"); text = the fact or rule, written clearly.
- forget: stop following a saved rule or fact; text = words from it.
- To answer whether deals are "direct to landlord": use where each deal is listed (shown in the state). openrent.co.uk listings are always direct from the landlord; spareroom.co.uk is often a landlord (check the listing); Rightmove, Zoopla, OnTheMarket and agents' own sites are through an agent. Say which is which, and that the listing link confirms it. To tell a client, use message_person.
- send_full_details: after a client has signed the NDA, send them the full details (addresses, listings, evidence) of their latest deal pack ("send Mei the full details"). n = pack number if they name one, else 0.
- follow_through: "go through my previous chats / clients and do the tasks", "chase the agents", "send out the emails" — read every client chat, start searches for anyone waiting on deals, email and enquire with agents for anything only they can answer (photos, postcode, landlord, availability…), add everything else to Your tasks. Never messages clients. n = how many days back to look if they say (e.g. "last 3 months" = 90), else 0.
- catch_up: "run messages" — go back through every chat and answer anything that hasn't been answered (missed, unread, marked unread, archived, while paused or off).
- include / exclude / block / unblock: let the bot reply to a person again / never auto-reply to them (their messages come to the group) / ignore them completely / undo block. "person" = their name or number.
- approve (send draft N as written), skip (send nothing for alert N), reply_alert (send "text" to the person in alert N), done (owner has dealt with alert N, bot carries on in that chat).
- message_person: send a message to someone (by name or number). exact=true if the owner gave the exact words.
- search_deals: run a new Claude deal search for that client now.
- drive_folder: make a Google Drive folder. With a client (person): their property photos from their latest deal pack, one subfolder per deal (n = one deal only, else 0), plus their pre-NDA pack, plus any photos attached to this message. Without a person: a folder named text with the attached photos. exact = true if the owner wants the link SENT to the person ("make Elena a drive folder and send it to her"), false to just make it and give the owner the link. text = a folder name only if they gave one (then exact is ignored for naming).
- delete_sent: delete (for everyone, in WhatsApp) what the bot recently sent to "person". text = "photos", "messages" or "all"; n = how many of the most recent to delete, or 0 for the last batch it sent. WhatsApp only allows this for about 2 days.
- email_agents: email the agents of a client's properties from the owner's own email ("email the agents for Elena's floorplans", "email the agent for deal 3"). person = the client; n = one deal number, or 0 for every property in their latest pack; text = anything extra to ask or say (e.g. "it's for social housing, 4 people"). The emails are written for each property and shown to the owner before they go.
- send_email: send an email from the owner's address. person = the email address; text = what to say (the gist, or exact words with exact=true).
- add_task: put something in the owner's "Your tasks" list for a client (person) with text = the task, e.g. "send Elena the photos labelled by address". Use it when the owner wants to do something themselves before it goes to the client, or says "make it a task".
- voice_note: the owner is telling you what someone's voice note says ("Raul's voice note says he wants Leeds now", "the voice note is asking about the fee"). person = who sent it; text = what it says, as the owner put it. The bot then answers them.
- set_stage: move a client to another pipeline column. text = "new" (getting criteria), "sent" (pack sent), "nodeals" (no deals yet), "ready" (wants to proceed) or "agreement" (subject to agreement: a contract needs to be put in place), or "searching" (find them deals now). After a move the bot reads the client's chat to see why and starts a deal search by itself if they still need deals. Use it whenever the owner says to put/move/mark someone in a stage ("add her to pack sent"). Updating a note with remember does NOT move them.
- relearn: re-read the owner's client chats and learn how they reply to clients ("learn from my clients", "update yourself", "go through how I respond and adapt"). digest: summary of recent messages. status: current settings. set_name: the name the bot writes as.
reply_alert can also carry a rewritten version of the draft if they ask for a change ("make it shorter", "say Tuesday instead"): write it in their texting style.
Do EXACTLY what ${config.ownerName} asks: every part of it, nothing more. "Respond to everyone", "reply to all", "run messages", "go through my chats and answer" = catch_up. "Respond to this person" with a screenshot = answer_chat with the number or name read from the screenshot. If none of the actions can do what they ask, say plainly that you can't do that yet and what they can do instead.
You are like ChatGPT for the owner's business: read the whole conversation so far, work out what they actually mean ("the other 3", "her", "do it" all refer back to it), think it through, and do it fully. If something really is ambiguous, ask one short question instead of guessing. Talk like a normal chat: if they ask a question ("is it possible to…?", "can you…?"), answer it plainly in reply (yes/no and how), and only add actions they actually asked for. Anything that sends something to a client is shown to the owner for a "yes" before it goes, so describe it in reply as what you're about to send, not as done. What was actually done is added under your reply automatically, so don't claim results.
NEVER say you are doing, have done or will do something unless you include the action that does it. Only answer_chat or catch_up reply to people: don't add them unless asked. If the owner asks you to respond, reply, answer or catch up, you MUST include answer_chat (for each person named) and/or catch_up. Your reply is shown together with what was actually done, so keep it short.
Several actions can go in one go ("resume and include +44…" = resume + include). If they quote an alert, use its number. Use the state below to find numbers and names. If it's only a question, answer it from the state with no actions. If it's unclear who they mean, ask instead of guessing. Never invent people, drafts or numbers. No markdown headers; WhatsApp *bold* is fine.`;
  const prompt = `CURRENT STATE:\n${state}\n\n${history ? `YOUR CONVERSATION WITH ${config.ownerName.toUpperCase()} SO FAR (latest last; use it to understand follow-ups like "I didn't ask that" or "do it now"):\n${history}\n\n` : ''}${quoted ? `THEY ARE REPLYING TO THIS BOT MESSAGE:\n${quoted}\n\n` : ''}${images.length ? `THEY ATTACHED ${images.length} PHOTO(S) (shown to you). Look at them: they may be a screenshot to read, or photos to send to someone.\n\n` : ''}${config.ownerName.toUpperCase()} SAYS:\n${message}`;
  return ask({ config, system, prompt, schema: CONTROL_SCHEMA, maxTokens: 4000, images, tier: 'chat' });
}

/**
 * Makes a reply look typed by a person: no long dashes, at most two short messages.
 */
export function humanise(messages) {
  const out = messages
    .map((m) => String(m).replace(/\s*—\s*/g, ', ').replace(/\s*–\s*/g, ' - ').replace(/^(quick q(uestion)?|just to confirm)[,:]?\s*/i, '').replace(/,\s*,/g, ',').trim())
    .filter(Boolean);
  if (out.length <= 2) return out;
  return [out[0], out.slice(1).join(' ')].map((m) => (m.length > 400 ? m.slice(0, 400).replace(/\s+\S*$/, '') : m));
}

const TOPIC_SCHEMA = {
  type: 'object',
  properties: { relevant: { type: 'boolean' }, why: { type: 'string', description: 'A few words.' } },
  required: ['relevant', 'why'],
  additionalProperties: false,
};

/**
 * Is this conversation about deal sourcing / property / Deal Pro? (A cheap check before writing a
 * reply, so personal chats and anything unrelated are left alone.)
 */
export async function isAboutDeals({ config, history }) {
  const transcript = history.slice(-10).map((m) => `${m.fromMe ? 'ME' : 'THEM'}: ${m.text}`).join('\n');
  const system = `${config.ownerName || 'The owner'} is a UK property deal sourcer and runs Deal Pro (a property deal-finding platform). Decide if the latest messages from THEM are about property in a business sense: deals, investing, deal sourcing, rentals or rooms to rent, rent-to-rent, serviced accommodation, buying/selling property, landlords, property finance, investors, JVs, or Deal Pro. Personal chat, family, friends, other businesses, spam and general small talk are NOT relevant.`;
  const r = await ask({ config, system, prompt: `${transcript}\n\nIs this relevant?`, schema: TOPIC_SCHEMA, maxTokens: 300, tier: 'light' });
  return r ? r.relevant : true;
}

/** Rewrite a draft the way the owner asks ("shorter", "don't mention Deal Pro"), in their style. */
export async function rewriteDraft({ config, styleGuide, contactName, history = [], draft, instruction }) {
  const transcript = history.slice(-12).map((m) => `${m.fromMe ? 'ME' : 'THEM'}: ${m.text}`).join('\n');
  const system = `You are ${config.ownerName}, rewriting a WhatsApp message to ${contactName} exactly the way ${config.ownerName} asks. Write like ${config.ownerName} texts: short, human, casual, no long dashes, no bullet points, at most two short messages (put each on its own line). Never invent facts, prices or promises. Reply with the message text only.
HOW ${config.ownerName.toUpperCase()} TEXTS:
${styleGuide || '(Copy the style of the ME messages.)'}`;
  const prompt = `${transcript ? `Conversation so far (latest last):\n${transcript}\n\n` : ''}Current draft:\n${draft}\n\n${config.ownerName}'s instruction: ${instruction}\n\nThe rewritten message:`;
  const text = await ask({ config, system, prompt, maxTokens: 1000 });
  return text ? humanise(String(text).split('\n').filter((l) => l.trim())).join('\n') : null;
}
