// Your property network, remembered: investors (people with money looking for deals) and people
// seeking investment (a deal or project that needs funding, a JV partner or a buyer), plus the
// matches the bot has suggested between them. Saved in network-<profile>.json on this Mac.
import fs from 'node:fs';
import { loadJson, saveJson } from './store.js';

const ROLES = ['investor', 'seeking_investment', 'both', 'other'];
const clean = (o, keys) => Object.fromEntries(keys.map((k) => [k, String(o?.[k] ?? '').trim().slice(0, 300)]).filter(([, v]) => v));
const INVESTOR_KEYS = ['strategies', 'areas', 'budget', 'finance', 'openToJV', 'notes'];
const SEEKING_KEYS = ['need', 'amount', 'strategy', 'area', 'offering', 'timeline'];

export function createNetwork(file) {
  let data = { people: {}, matches: [] };
  try {
    data = { people: {}, matches: [], ...loadJson(file, {}) };
  } catch {
    // nothing saved yet
  }
  const save = () => saveJson(file, data);

  const isInvestor = (p) => p && (p.role === 'investor' || p.role === 'both');
  const isSeeker = (p) => p && (p.role === 'seeking_investment' || p.role === 'both') && !!p.seeking?.need;

  return {
    people: () => data.people,
    save,
    matches: () => data.matches,
    get: (id) => data.people[id],
    isInvestor,
    isSeeker,

    /**
     * Update what we know about someone. Only fills in what's new: a blank never wipes
     * something we already knew. Returns { person, changed: { investor, seeking } }.
     */
    remember(id, { name, number, role, investorProfile, seeking, summary, source }) {
      const before = data.people[id] || { id, role: 'other', investor: {}, seeking: {}, createdAt: new Date().toISOString() };
      const p = { ...before, investor: { ...before.investor }, seeking: { ...before.seeking } };
      if (name) p.name = name;
      if (number) p.number = String(number).replace(/\D/g, '');
      if (ROLES.includes(role) && role !== 'other') {
        // investor + seeking at different times = both
        if (before.role && before.role !== 'other' && before.role !== role && role !== 'both') p.role = 'both';
        else p.role = role;
      }
      Object.assign(p.investor, clean(investorProfile, INVESTOR_KEYS));
      Object.assign(p.seeking, clean(seeking, SEEKING_KEYS));
      if (summary) p.summary = String(summary).slice(0, 200);
      if (source && !p.source) p.source = source;
      const changed = {
        investor: JSON.stringify(before.investor || {}) !== JSON.stringify(p.investor) || (isInvestor(p) && !isInvestor(before)),
        seeking: JSON.stringify(before.seeking || {}) !== JSON.stringify(p.seeking) || (isSeeker(p) && !isSeeker(before)),
      };
      if (changed.investor || changed.seeking || JSON.stringify(before) !== JSON.stringify(p)) {
        p.updatedAt = new Date().toISOString();
        data.people[id] = p;
        save();
      }
      return { person: data.people[id] || p, changed };
    },

    /** Set someone's details by hand (from the dashboard): replaces rather than merges. */
    set(id, input) {
      const before = data.people[id] || { id, createdAt: new Date().toISOString() };
      data.people[id] = {
        ...before,
        name: String(input.name || before.name || '').trim().slice(0, 80),
        number: String(input.number || before.number || '').replace(/\D/g, ''),
        role: ROLES.includes(input.role) ? input.role : before.role || 'other',
        investor: clean(input.investor, INVESTOR_KEYS),
        seeking: clean(input.seeking, SEEKING_KEYS),
        summary: String(input.summary ?? before.summary ?? '').slice(0, 200),
        source: before.source || 'manual',
        updatedAt: new Date().toISOString(),
      };
      save();
      return data.people[id];
    },

    remove(id) {
      delete data.people[id];
      data.matches = data.matches.filter((m) => m.seekerId !== id && m.investorId !== id);
      save();
    },

    investors: (exceptId) => Object.values(data.people).filter((p) => isInvestor(p) && p.id !== exceptId),
    seekers: () => Object.values(data.people).filter(isSeeker),

    /** A match is only ever suggested once per seeker/investor pair (unless the need changes). */
    findMatch: (seekerId, investorId) => data.matches.find((m) => m.seekerId === seekerId && m.investorId === investorId),
    addMatch(m) {
      const match = { id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, status: 'suggested', at: new Date().toISOString(), ...m };
      data.matches.push(match);
      save();
      return match;
    },
    updateMatch(id, patch) {
      const m = data.matches.find((x) => x.id === id);
      if (!m) return null;
      Object.assign(m, patch, { updatedAt: new Date().toISOString() });
      save();
      return m;
    },
    /** Open offers made to this investor (so the AI knows what it offered them). */
    offersTo: (investorId) => data.matches.filter((m) => m.investorId === investorId && m.status === 'offered'),
    /** Matches being worked on for this seeker. */
    matchesFor: (seekerId) => data.matches.filter((m) => m.seekerId === seekerId && !['dismissed', 'declined'].includes(m.status)),
  };
}

/** A short, anonymous description of what someone needs (no names or numbers). */
export const needText = (p) =>
  [p.seeking?.need, p.seeking?.amount && `amount: ${p.seeking.amount}`, p.seeking?.strategy, p.seeking?.area, p.seeking?.offering && `offering: ${p.seeking.offering}`, p.seeking?.timeline && `timeline: ${p.seeking.timeline}`]
    .filter(Boolean)
    .join(' · ');
export const investorText = (p) =>
  [p.investor?.strategies, p.investor?.areas, p.investor?.budget, p.investor?.finance, p.investor?.openToJV && `JV: ${p.investor.openToJV}`, p.investor?.notes].filter(Boolean).join(' · ');
