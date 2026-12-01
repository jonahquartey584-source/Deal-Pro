// Talks to the Qp Homebase planner app running on the same Mac (http://localhost:4321) and keeps
// its "Deal sourcing" CRM dashboard up to date.
//
// In Qp Homebase a CRM dashboard joins a plan and a CRM business that share a name. The bot finds
// the dashboard by name (default "Deal sourcing") and uses its plan and its CRM business:
//   - every investor is a CRM contact under that business; their stage only ever moves forward
//     (lead → contacted → proposal) so a stage you set by hand (won, lost) is never undone
//   - no follow-up dates (they'd fill My day with reminders), except calls you approve
//   - Deal Pro prospects go to a separate "Deal Pro" CRM business
//   - each step (criteria received, pack sent, wants to proceed…) is logged as contact activity
// Qp Homebase only lets other programs change the CRM (to-dos, tasks, plans and the timetable
// are the app's own), so the bot keeps to the CRM: booked calls become CRM follow-ups on that
// day (they show on My day) with a "call booked" activity.
// If the planner isn't running, every call quietly does nothing and the bot keeps working.

const STAGE = { new: 'lead', searching: 'lead', nodeals: 'lead', sent: 'contacted', ready: 'proposal', agreement: 'proposal' };
const ORDER = ['lead', 'contacted', 'proposal', 'won', 'lost'];
const key = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function createHomebase(config, log = console) {
  const opts = () => config.qpHomebase ?? {};
  const enabled = opts().enabled !== false;
  // "localhost" can resolve to the IPv6 address (::1) first on a Mac, but Qp Homebase only listens
  // on 127.0.0.1, so always use that address for a planner on this Mac.
  const base = () => (opts().url || 'http://127.0.0.1:4321').replace(/\/+$/, '').replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
  const dashboardName = () => opts().dashboard || opts().plan || opts().crmBusiness || config.leadTasks?.plan || 'Deal sourcing';
  let warned = false;
  let ids = null; // { name, planId, businessId } for the Deal sourcing dashboard
  const otherBusinesses = new Map(); // e.g. "Deal Pro" -> businessId
  let lastStatus = { connected: false, dashboard: dashboardName(), planId: null, businessId: null, error: null };

  async function api(method, path, body) {
    const res = await fetch(base() + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `Qp Homebase answered ${res.status}`), { status: res.status });
    return data;
  }

  async function safely(what, fn) {
    if (!enabled) return null;
    try {
      const out = await fn();
      warned = false;
      return out;
    } catch (err) {
      const cause = err.cause?.code || err.cause?.message;
      lastStatus = { ...lastStatus, connected: false, error: `${err.message}${cause ? ` (${cause})` : ''} — while trying to ${what}` };
      ids = null; // look the dashboard up again next time (it may have been renamed or deleted)
      if (!warned) log.error(`Qp Homebase: couldn't ${what} (${err.message}). Is the planner running at ${base()}?`);
      warned = true;
      return null;
    }
  }

  /** Find the "Deal sourcing" dashboard's CRM business (creating it if needed, with the dashboard's name). */
  async function resolve() {
    const name = dashboardName();
    if (ids && key(ids.name) === key(name)) return ids;
    let dash = null;
    try {
      const { dashboards } = await api('GET', '/api/crm/dashboards');
      dash = dashboards.find((d) => key(d.name) === key(name)) || null;
    } catch (err) {
      if (err.status !== 404) throw err; // an older Qp Homebase without dashboards
    }
    const title = dash?.name || name;
    let businessId = dash?.businessId || null;
    if (!businessId) {
      const { businesses } = await api('GET', '/api/crm');
      businessId = businesses.find((b) => key(b.name) === key(title))?.id || (await api('POST', '/api/crm/businesses', { name: title, emoji: '🏘️' })).id;
    }
    ids = { name: title, planId: dash?.planId || null, businessId };
    lastStatus = { connected: true, dashboard: title, planId: ids.planId, businessId, error: null };
    return ids;
  }

  /** A CRM business by name (e.g. "Deal Pro"), created if it doesn't exist. */
  async function businessId(name) {
    if (key(name) === key(dashboardName())) return (await resolve()).businessId;
    if (otherBusinesses.has(key(name))) return otherBusinesses.get(key(name));
    const { businesses } = await api('GET', '/api/crm');
    const id = businesses.find((b) => key(b.name) === key(name))?.id || (await api('POST', '/api/crm/businesses', { name, emoji: '🚀' })).id;
    otherBusinesses.set(key(name), id);
    return id;
  }
  /** Only real phone numbers (WhatsApp's internal IDs are not phone numbers). */
  const realPhone = (p) => {
    const d = String(p || '').replace(/\D/g, '');
    return /^(44\d{10}|[1-9]\d{9,12})$/.test(d) && !(d.length === 14 || d.length === 15) ? `+${d}` : '';
  };

  const today = (plusDays = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + plusDays);
    return d.toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
  };

  return {
    enabled,
    get dashboardName() {
      return dashboardName();
    },
    url: () => base(),
    status: () => lastStatus,

    /** Check the planner and the dashboard (used by the bot's dashboard and diagnostics). */
    check: () =>
      safely('reach the planner', async () => {
        ids = null;
        await resolve();
        return lastStatus;
      }),

    /** Plans belong to Qp Homebase itself (other programs can't change them), so this does nothing. */
    upsertStep: async () => null,

    /**
     * Add or update a CRM contact (Deal sourcing by default; business: "Deal Pro" for prospects).
     * Only the CRM: no follow-up dates (they'd fill My day with reminders) except booked calls.
     * Never creates a duplicate: an existing contact with the same number or name is updated.
     * Returns the contact id.
     */
    upsertContact: (lead, { name, phone, notes, stage, crmStage, business, source }) =>
      safely('update the CRM', async () => {
        const biz = business ? await businessId(business) : (await resolve()).businessId;
        const wanted = crmStage || STAGE[stage] || 'lead';
        const value = !business && Number(opts().dealValue) > 0 ? Number(opts().dealValue) : undefined;
        const tel = realPhone(phone);
        const cleanName = /^\+?\d{9,}$/.test(String(name || '').trim()) && !tel ? 'WhatsApp contact' : name;
        const body = {
          name: cleanName,
          ...(tel ? { phone: tel } : {}),
          notes,
          source: source || (lead.channel === 'linkedin' ? 'LinkedIn' : 'WhatsApp'),
          tags: [business ? 'deal-pro' : 'investor', lead.channel === 'linkedin' ? 'linkedin' : 'whatsapp', 'whatsapp-bot'],
          ...(value !== undefined ? { value } : {}),
        };
        const { contacts } = await api('GET', `/api/crm?business=${encodeURIComponent(biz)}`);
        const digits = (x) => String(x || '').replace(/\D/g, '');
        const current =
          (lead.contactId && contacts.find((c) => c.id === lead.contactId)) ||
          (tel && contacts.find((c) => digits(c.phone) === digits(tel))) ||
          contacts.find((c) => key(c.name) === key(cleanName) && cleanName !== 'WhatsApp contact');
        if (current) {
          // Only move forward, and never undo won/lost that you set yourself.
          const now = ORDER.indexOf(current.stage);
          const next = ORDER.indexOf(wanted);
          const patch = { ...body, ...(next > now && !['won', 'lost'].includes(current.stage) ? { stage: wanted } : crmStage && ['won', 'lost'].includes(crmStage) ? { stage: crmStage } : {}) };
          return (await api('PATCH', `/api/crm/contacts/${current.id}`, patch)).id;
        }
        return (await api('POST', '/api/crm/contacts', { ...body, stage: wanted, businessId: biz })).id;
      }),

    /** Remove follow-up dates the bot set on its contacts in the past (they showed as My day reminders). */
    clearBotFollowUps: (keepIds = []) =>
      safely('tidy CRM follow-ups', async () => {
        const { businessId: biz } = await resolve();
        const { contacts } = await api('GET', `/api/crm?business=${encodeURIComponent(biz)}`);
        let n = 0;
        for (const c of contacts) {
          if (!c.followUp || !(c.tags || []).includes('whatsapp-bot') || keepIds.includes(c.id)) continue;
          await api('PATCH', `/api/crm/contacts/${c.id}`, { followUp: null }).catch(() => api('PATCH', `/api/crm/contacts/${c.id}`, { followUp: '' }));
          n++;
        }
        return n;
      }),

    /** Log something that happened on the contact (shows in the dashboard's activity feed). */
    logActivity: (contactId, text, type = 'message') =>
      contactId ? safely('log CRM activity', () => api('POST', `/api/crm/contacts/${contactId}/activities`, { type, text })) : null,

    /**
     * A booked call: the contact's CRM follow-up is set to that day (it shows on My day) and a
     * "call booked" activity is logged. Creates the contact if needed. Returns the contact id.
     */
    addCall: ({ contactId, name, phone, date, start, minutes = 30, notes = '' }) =>
      safely('add the call to the CRM', async () => {
        const { businessId } = await resolve();
        let id = contactId;
        if (id) {
          try {
            await api('PATCH', `/api/crm/contacts/${id}`, { followUp: date });
          } catch {
            id = null; // deleted in the planner
          }
        }
        if (!id) id = (await api('POST', '/api/crm/contacts', { name, phone: phone ? `+${String(phone).replace(/\D/g, '')}` : '', businessId, stage: 'contacted', source: 'WhatsApp', tags: ['whatsapp-bot'], followUp: date, notes })).id;
        await api('POST', `/api/crm/contacts/${id}/activities`, { type: 'call', text: `📞 Call booked: ${date} at ${start} (${minutes} min)${notes ? `\n${notes}` : ''}`, followUp: date });
        return id;
      }),

    /** To-dos belong to Qp Homebase itself (other programs can't add them), so this does nothing. */
    addTodo: async () => null,
  };
}
