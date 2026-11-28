// Talks to the Qp Homebase planner app running on the same Mac (http://localhost:4321) and keeps
// its "Deal sourcing" CRM dashboard up to date.
//
// In Qp Homebase a CRM dashboard joins a plan and a CRM business that share a name. The bot finds
// the dashboard by name (default "Deal sourcing") and uses its plan and its CRM business:
//   - every investor is a CRM contact under that business; their stage only ever moves forward
//     (lead → contacted → proposal) so a stage you set by hand (won, lost) is never undone,
//     and a follow-up date is set at each step so the dashboard shows who is due or overdue
//   - each step (criteria received, pack sent, wants to proceed…) is logged as contact activity
//   - every investor is also a step in the plan, so the dashboard's "next steps" show them
//   - anything you have to answer yourself becomes a to-do for today
// If the planner isn't running, every call quietly does nothing and the bot keeps working.

const STAGE = { new: 'lead', searching: 'lead', nodeals: 'lead', sent: 'contacted', ready: 'proposal' };
const ORDER = ['lead', 'contacted', 'proposal', 'won', 'lost'];
const FOLLOW_UP_DAYS = { new: 1, searching: 1, nodeals: 0, sent: 2, ready: 0 };
const key = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function createHomebase(config, log = console) {
  const opts = () => config.qpHomebase ?? {};
  const enabled = opts().enabled !== false;
  // "localhost" can resolve to the IPv6 address (::1) first on a Mac, but Qp Homebase only listens
  // on 127.0.0.1, so always use that address for a planner on this Mac.
  const base = () => (opts().url || 'http://127.0.0.1:4321').replace(/\/+$/, '').replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
  const dashboardName = () => opts().dashboard || opts().plan || opts().crmBusiness || config.leadTasks?.plan || 'Deal sourcing';
  let warned = false;
  let ids = null; // { name, planId, businessId }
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

  /** Find the "Deal sourcing" dashboard and make sure it has both a plan and a CRM business. */
  async function resolve() {
    const name = dashboardName();
    if (ids && key(ids.name) === key(name)) {
      return ids;
    }
    let dash = null;
    try {
      const { dashboards } = await api('GET', '/api/crm/dashboards');
      dash = dashboards.find((d) => key(d.name) === key(name)) || null;
    } catch (err) {
      if (err.status !== 404) throw err; // an older Qp Homebase without dashboards: fall back below
    }
    let planId = dash?.planId || null;
    let businessId = dash?.businessId || null;
    const title = dash?.name || name;

    if (!planId) {
      const { plans } = await api('GET', '/api/plans');
      planId =
        plans.find((p) => key(p.title) === key(title))?.id ||
        (await api('POST', '/api/plans', { title, emoji: '🏘️', business: true, goal: 'Find deals for every investor who messages on WhatsApp, send them a deal pack, and get them to move forward.', steps: [] })).id;
    }
    if (!businessId) {
      const { businesses } = await api('GET', '/api/crm');
      businessId = businesses.find((b) => key(b.name) === key(title))?.id || (await api('POST', '/api/crm/businesses', { name: title, emoji: '🏘️' })).id;
    }
    // Make sure the plan always shows as a business dashboard.
    await api('PATCH', `/api/plans/${planId}`, { business: true }).catch(() => {});
    ids = { name: title, planId, businessId };
    lastStatus = { connected: true, dashboard: title, planId, businessId, error: null };
    return ids;
  }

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

    /** Add or update this investor's step in the Deal sourcing plan. Returns the step id. */
    upsertStep: (lead, text, { done = false } = {}) =>
      safely('update the Deal sourcing plan', async () => {
        const { planId } = await resolve();
        let plan;
        try {
          plan = await api('GET', `/api/plans`).then((r) => r.plans.find((p) => p.id === planId));
        } catch {
          plan = null;
        }
        if (!plan) {
          ids = null; // the plan was deleted: find or make it again
          return null;
        }
        const steps = plan.steps.map((s) => ({ id: s.id, text: s.text, done: s.done, due: s.due }));
        const i = lead.stepId ? steps.findIndex((s) => s.id === lead.stepId) : -1;
        const due = today(FOLLOW_UP_DAYS[lead.stage || 'new'] ?? 1);
        if (i >= 0) steps[i] = { ...steps[i], text, done, due: done ? steps[i].due : due };
        else steps.push({ text, done, due });
        const updated = await api('PATCH', `/api/plans/${planId}`, { steps });
        const step = i >= 0 ? updated.steps.find((s) => s.id === lead.stepId) : updated.steps[updated.steps.length - 1];
        return step?.id ?? null;
      }),

    /** Add or update this investor's CRM contact on the Deal sourcing dashboard. Returns the contact id. */
    upsertContact: (lead, { name, phone, notes, stage }) =>
      safely('update the CRM', async () => {
        const { businessId } = await resolve();
        const wanted = STAGE[stage] || 'lead';
        const value = Number(opts().dealValue) > 0 ? Number(opts().dealValue) : undefined;
        const body = {
          name,
          phone: phone ? `+${String(phone).replace(/\D/g, '')}` : '',
          notes,
          source: 'WhatsApp',
          tags: ['investor', 'whatsapp-bot'],
          followUp: today(FOLLOW_UP_DAYS[stage || 'new'] ?? 1),
          ...(value !== undefined ? { value } : {}),
        };
        if (lead.contactId) {
          const { contacts } = await api('GET', `/api/crm?business=${encodeURIComponent(businessId)}`);
          const current = contacts.find((c) => c.id === lead.contactId);
          if (current) {
            // Only move forward, and never undo won/lost that you set yourself.
            const now = ORDER.indexOf(current.stage);
            const next = ORDER.indexOf(wanted);
            const patch = { ...body, ...(next > now && !['won', 'lost'].includes(current.stage) ? { stage: wanted } : {}) };
            if (['won', 'lost'].includes(current.stage)) delete patch.followUp;
            return (await api('PATCH', `/api/crm/contacts/${lead.contactId}`, patch)).id;
          }
        }
        return (await api('POST', '/api/crm/contacts', { ...body, stage: wanted, businessId })).id;
      }),

    /** Log something that happened on the contact (shows in the dashboard's activity feed). */
    logActivity: (contactId, text, type = 'message') =>
      contactId ? safely('log CRM activity', () => api('POST', `/api/crm/contacts/${contactId}/activities`, { type, text })) : null,

    /** Put a call in the Qp Homebase timetable (date YYYY-MM-DD, start HH:MM). Returns the item id. */
    addCall: ({ title, date, start, minutes = 30, notes = '' }) =>
      safely('add the call to your timetable', async () => {
        const [h, m] = start.split(':').map(Number);
        const endMin = h * 60 + m + (Number(minutes) || 30);
        const end = `${String(Math.floor(endMin / 60) % 24).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
        return (await api('POST', '/api/schedule', { title, date, start, end, notes, priority: 'high', source: 'whatsapp-bot' })).id;
      }),

    /** A to-do for today, e.g. "Respond to Sam about a JV". */
    addTodo: (text) => safely('add a to-do', async () => (await api('POST', '/api/todos', { text, scope: 'day' })).id),
  };
}
