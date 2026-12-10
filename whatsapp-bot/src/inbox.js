// Reads your Gmail inbox (same address and app password as sending) for agents' replies, so the bot
// can pass the answers on to the client. Read-only: it never deletes, moves or marks anything as read.
// The mail packages load only when needed, so a missing install never stops the bot starting.
let libs = null;
async function loadLibs() {
  if (!libs) {
    try {
      const [{ ImapFlow }, { simpleParser }] = await Promise.all([import('imapflow'), import('mailparser')]);
      libs = { ImapFlow, simpleParser };
    } catch {
      throw new Error('reading Gmail needs two new packages: run  npm install  in the whatsapp-bot folder, then restart the bot');
    }
  }
  return libs;
}

export function createInbox({ getConfig, log = console }) {
  const cfg = () => getConfig().email ?? {};
  const password = () => (process.env.EMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  const ready = () => Boolean(cfg().address && password() && cfg().enabled !== false && cfg().readReplies !== false);

  /**
   * New emails since `sinceUid` (exclusive), newest last: [{ uid, from, fromName, to, subject, text, date,
   * messageId, inReplyTo, references, attachments: [{ filename, contentType, data (base64) }] }].
   * Skips emails you sent. On the first run (no sinceUid) only looks at the last `days` days.
   */
  async function fetchNew({ sinceUid = 0, days = 7, max = 60 } = {}) {
    if (!ready()) throw new Error("Email isn't set up (address and app password), so I can't read agents' replies.");
    const { ImapFlow, simpleParser } = await loadLibs();
    const c = cfg();
    const gmail = !c.imapHost && (!c.host || /gmail|googlemail/i.test(c.host) || /@(gmail|googlemail)\.com$/i.test(c.address || ''));
    const client = new ImapFlow({ host: gmail ? 'imap.gmail.com' : c.imapHost || c.host, port: c.imapPort || 993, secure: true, auth: { user: c.user || c.address, pass: password() }, logger: false });
    const out = [];
    let lastUid = sinceUid;
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const query = sinceUid ? { uid: `${sinceUid + 1}:*` } : { since: new Date(Date.now() - days * 86_400_000) };
        const uids = (await client.search(query, { uid: true })) || [];
        for (const uid of uids.filter((u) => u > sinceUid).slice(-max)) {
          const msg = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
          if (!msg?.source) continue;
          lastUid = Math.max(lastUid, uid);
          const m = await simpleParser(msg.source);
          const from = m.from?.value?.[0] || {};
          if (String(from.address || '').toLowerCase() === String(c.address).toLowerCase()) continue;
          out.push({
            uid,
            from: String(from.address || '').toLowerCase(),
            fromName: from.name || '',
            to: (m.to?.value || []).map((x) => x.address).join(', '),
            subject: m.subject || '',
            text: String(m.text || '').replace(/\r/g, '').slice(0, 8000),
            links: [...String(m.html || '').matchAll(/href=["']([^"']+)["']/gi)].map((x) => x[1].replace(/&amp;/g, '&')).filter((u) => /^https?:/.test(u)).slice(0, 60),
            date: (m.date || new Date()).toISOString(),
            messageId: m.messageId || '',
            inReplyTo: m.inReplyTo || '',
            references: [].concat(m.references || []),
            attachments: (m.attachments || [])
              .filter((a) => /^image\/|application\/pdf/.test(a.contentType) && a.size < 8_000_000)
              .slice(0, 10)
              .map((a) => ({ filename: a.filename || 'file', contentType: a.contentType, data: a.content.toString('base64') })),
          });
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => {});
    }
    return { emails: out, lastUid };
  }

  return { ready, fetchNew };
}
