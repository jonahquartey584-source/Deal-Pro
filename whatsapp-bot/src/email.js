// Email from your own Gmail (or any SMTP account), so the bot can email agents for you.
// Settings: "email": { "address": "you@gmail.com" } in config.business.json, and the app password
// in Terminal (never in the settings file): EMAIL_APP_PASSWORD. For Gmail: Google Account → Security →
// 2-Step Verification on → App passwords → create one for "Mail". Sent emails appear in your Gmail "Sent".
import nodemailer from 'nodemailer';

export function createEmail({ getConfig }) {
  const cfg = () => getConfig().email ?? {};
  const password = () => (process.env.EMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  let transport = null;
  let transportKey = '';

  function getTransport() {
    const c = cfg();
    const key = `${c.address}|${c.host}|${password().length}`;
    if (transport && key === transportKey) return transport;
    const gmail = !c.host || /gmail|googlemail/i.test(c.host) || /@(gmail|googlemail)\.com$/i.test(c.address || '');
    transport = nodemailer.createTransport(
      gmail
        ? { host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: c.address, pass: password() } }
        : { host: c.host, port: c.port || 465, secure: (c.port || 465) === 465, auth: { user: c.user || c.address, pass: password() } },
    );
    transportKey = key;
    return transport;
  }

  const ready = () => Boolean(cfg().address && password() && cfg().enabled !== false);

  return {
    ready,
    address: () => cfg().address || '',
    status: () => ({ enabled: cfg().enabled !== false, address: cfg().address || '', hasPassword: !!password() }),
    /** Check the login works (for diagnostics). */
    async verify() {
      if (!ready()) throw new Error(!cfg().address ? 'No email address set' : 'No app password set');
      await getTransport().verify();
      return true;
    },
    /** Send one email from your account. Returns the message id. */
    async send({ to, subject, text, cc, replyTo }) {
      if (!ready()) throw new Error("Email isn't set up yet: add your address and app password (see the handbook → Email).");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to || ''))) throw new Error(`"${to}" isn't an email address.`);
      const c = cfg();
      const info = await getTransport().sendMail({
        from: c.name ? `"${c.name}" <${c.address}>` : c.address,
        to,
        cc: cc || undefined,
        replyTo: replyTo || undefined,
        subject: String(subject || '').slice(0, 200),
        text: String(text || ''),
      });
      return info.messageId;
    },
  };
}
