// Pure decision logic: given an incoming message and the current state, decide what to do.
// Kept free of WhatsApp and network code so it can be tested on its own.

/** Strip everything but digits, so "+44 7700 900123" and "447700900123@c.us" compare equal. */
export function digits(value) {
  return String(value ?? '').replace(/@.*$/, '').replace(/\D/g, '');
}

/**
 * True when the person is in the list. Entries can be phone numbers in any format
 * ("+44 7700 900123") or contact names as saved in your phone ("Mum").
 */
export function inList({ number, name }, list = []) {
  const n = digits(number);
  const nm = String(name ?? '').trim().toLowerCase();
  return list.some((entry) => {
    const e = String(entry).trim();
    const d = digits(e);
    if (d.length >= 6) return d === n; // looks like a phone number
    return e.toLowerCase() === nm && nm !== '';
  });
}

function toMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
}

/** True when `date` falls inside quiet hours. Handles ranges that cross midnight (22:00 to 08:00). */
export function isQuietTime(quietHours, date = new Date()) {
  if (!quietHours?.enabled) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const start = toMinutes(quietHours.start);
  const end = toMinutes(quietHours.end);
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

/**
 * Decide how to handle one incoming message.
 *
 * Returns { action, reason, until? } where action is one of:
 *   "ignore"  - do nothing (group or blocked)
 *   "wait"    - not now: try again at `until` (you're texting them yourself, reply limit, quiet hours)
 *   "forward" - don't reply, just send it to your homebase chat (excluded, paused, waiting on you)
 *   "ai"      - let the bot handle it (reply in your style, or "hold on" + forward)
 */
export function decide({
  config,
  person, // { number, name }
  isGroup,
  now = new Date(),
  youRepliedAt, // last time YOU typed in this chat yourself
  waitingOnYou, // the bot said "hold on" here and you haven't answered yet
  repliesLastHour = 0,
  oldestReplyInHour, // time of the oldest bot reply in the last hour (for when the limit frees up)
}) {
  if (isGroup && !config.replyToGroups) return { action: 'ignore', reason: 'group chat' };
  if (inList(person, config.blockList)) return { action: 'ignore', reason: 'blocked' };

  // You're texting them yourself: the bot waits until you've been quiet for a few minutes, then carries on.
  const takeoverMs = (config.youTakeOverMinutes ?? 3) * 60_000;
  if (youRepliedAt && now - youRepliedAt < takeoverMs) {
    return { action: 'wait', reason: "you're texting them yourself", until: new Date(+youRepliedAt + takeoverMs + 15_000) };
  }

  if (inList(person, config.excludeList)) return { action: 'forward', reason: 'excluded: you reply to them yourself' };
  if (config.mode === 'off') return { action: 'forward', reason: 'bot is paused' };
  if (waitingOnYou) return { action: 'forward', reason: 'waiting on you (already said hold on)' };
  if (repliesLastHour >= (config.maxRepliesPerChatPerHour ?? 20)) {
    const until = new Date((oldestReplyInHour ? +oldestReplyInHour : +now) + 3_600_000 + 30_000);
    return { action: 'wait', reason: 'reply limit for this chat reached', until };
  }
  if (isQuietTime(config.quietHours, now)) return { action: 'wait', reason: 'quiet hours', until: quietEnds(config.quietHours, now) };

  return { action: 'ai', reason: 'automated' };
}

/** When the current quiet hours end. */
export function quietEnds(quietHours, now = new Date()) {
  const end = toMinutes(quietHours.end);
  const d = new Date(now);
  d.setHours(Math.floor(end / 60), end % 60, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}
