// The bot's memory, so it adapts over time (kept on this Mac in memory.<profile>.json):
//   - instructions: standing rules you give it ("always mention Deal Pro to agents")
//   - people: short facts about each contact ("cash buyer, wants HMOs in Leeds")
//   - corrections: drafts you changed before sending, so it learns how you'd have said it
import { loadJson, saveJson } from './store.js';

export function createMemory(file) {
  const data = { instructions: [], people: {}, corrections: [], answers: [], ...loadJson(file, {}) };
  data.answers ??= [];
  const save = () => saveJson(file, data);
  const norm = (t) => String(t || '').trim().replace(/\s+/g, ' ');

  return {
    instructions: () => data.instructions,
    remember(text, chatId = null, name = '') {
      const t = norm(text).slice(0, 400);
      if (!t) return false;
      if (chatId) {
        const p = (data.people[chatId] ??= { name, notes: [] });
        if (!p.notes.some((n) => n.toLowerCase() === t.toLowerCase())) p.notes.push(t);
        if (p.notes.length > 20) p.notes.splice(0, p.notes.length - 20);
        p.updatedAt = new Date().toISOString();
      } else if (!data.instructions.some((i) => i.text.toLowerCase() === t.toLowerCase())) {
        data.instructions.push({ text: t, at: new Date().toISOString() });
        if (data.instructions.length > 60) data.instructions.shift();
      }
      save();
      return true;
    },
    forget(text) {
      const t = norm(text).toLowerCase();
      const before = data.instructions.length;
      data.instructions = data.instructions.filter((i) => !i.text.toLowerCase().includes(t));
      for (const p of Object.values(data.people)) p.notes = p.notes.filter((n) => !n.toLowerCase().includes(t));
      save();
      return before - data.instructions.length;
    },
    person: (chatId) => data.people[chatId] || null,
    setSummary(chatId, name, summary) {
      const p = (data.people[chatId] ??= { name, notes: [] });
      p.summary = norm(summary).slice(0, 600);
      p.summaryAt = new Date().toISOString();
      p.name = name || p.name;
      save();
    },
    /** You changed a draft before sending: remember both, to learn from. */
    correction({ chatName, them, draft, final }) {
      if (!draft || !final || norm(draft) === norm(final)) return;
      data.corrections.push({ chatName, them: norm(them).slice(0, 300), draft: norm(draft).slice(0, 500), final: norm(final).slice(0, 500), at: new Date().toISOString() });
      if (data.corrections.length > 80) data.corrections.splice(0, data.corrections.length - 80);
      save();
    },
    recentCorrections: (n = 8) => data.corrections.slice(-n),
    /** The bot held a question for you and you answered it yourself: answer that kind of question the same way next time. */
    learnAnswer({ chatName, question, answer }) {
      const q = norm(question).slice(0, 400), a = norm(answer).slice(0, 600);
      if (!q || a.length < 12) return false;
      data.answers.push({ chatName, question: q, answer: a, at: new Date().toISOString() });
      if (data.answers.length > 40) data.answers.splice(0, data.answers.length - 40);
      save();
      return true;
    },
    answers: () => data.answers,
    /** Replace the answers learned from a full read of your client chats (your own one-off answers are kept). */
    setScannedAnswers(list) {
      data.answers = data.answers.filter((a) => a.source !== 'scan');
      for (const x of list.slice(0, 25)) data.answers.push({ chatName: 'your client chats', question: norm(x.question).slice(0, 400), answer: norm(x.answer).slice(0, 600), source: 'scan', at: new Date().toISOString() });
      if (data.answers.length > 60) data.answers.splice(0, data.answers.length - 60);
      save();
    },
    /** Everything the reply writer should know, as text. */
    forReply(chatId) {
      const lines = [];
      if (data.instructions.length) lines.push(`STANDING INSTRUCTIONS FROM THE OWNER (always follow):\n${data.instructions.map((i) => `- ${i.text}`).join('\n')}`);
      const p = data.people[chatId];
      if (p?.summary || p?.notes?.length) lines.push(`WHAT YOU KNOW ABOUT THIS PERSON:\n${[p.summary, ...(p.notes || [])].filter(Boolean).map((x) => `- ${x}`).join('\n')}`);
      const a = data.answers.slice(-25);
      if (a.length) lines.push(`QUESTIONS YOU COULDN'T ANSWER BEFORE, AND HOW THE OWNER ANSWERED THEM HIMSELF (when someone asks the same kind of thing, answer it the same way yourself, in your own words for this chat; do NOT hold or say "hold on" for these):\n${a.map((x) => `THEY ASKED: ${x.question}\nOWNER ANSWERED: ${x.answer}`).join('\n---\n')}`);
      const c = data.corrections.slice(-8);
      if (c.length) lines.push(`HOW THE OWNER CORRECTED YOUR RECENT DRAFTS (learn from these: write like the FINAL versions):\n${c.map((x) => `THEM: ${x.them}\nYOUR DRAFT: ${x.draft}\nOWNER SENT: ${x.final}`).join('\n---\n')}`);
      return lines.join('\n\n');
    },
    stats: () => ({ instructions: data.instructions.length, people: Object.keys(data.people).length, corrections: data.corrections.length }),
  };
}
