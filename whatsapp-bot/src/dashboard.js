// The local dashboard: http://localhost:<port>. Only answers on this Mac (127.0.0.1), only to
// localhost names, and only accepts changes from its own page.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Too large (photos must be under about 15 MB in total)');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

/**
 * bot: { state(), chat(id), approve(n, text), skip(n), setMode(mode), search(id), saveClient(input),
 *        removeClient(id), diagnostics(), fix(action), packPath(name) }
 * activity: from createActivity()
 */
export function startDashboard({ port, page, bot, activity, log = console }) {
  const html = () => fs.readFileSync(page, 'utf8');

  const server = http.createServer(async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      const hostname = (req.headers.host || '').replace(/:\d+$/, '');
      if (!LOCAL_HOSTS.has(hostname)) throw new HttpError(403, 'Forbidden host');
      const url = new URL(req.url, `http://${req.headers.host}`);

      if (url.pathname.startsWith('/api/') && req.method !== 'GET') {
        // Changes only from this page: a custom header can't be sent cross-site without a preflight we never allow.
        if (req.headers['x-dashboard'] !== '1') throw new HttpError(403, 'Forbidden');
        const origin = req.headers.origin;
        if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'Forbidden origin');
      }

      if (req.method === 'GET' && url.pathname === '/') return send(200, html(), 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/handbook') {
        const file = path.join(path.dirname(page), 'handbook.html');
        if (!fs.existsSync(file)) throw new HttpError(404, 'Handbook missing: run npm run update');
        return send(200, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>' + fs.readFileSync(file, 'utf8') + '</body></html>', 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return send(200, await bot.state());
      if (req.method === 'GET' && url.pathname === '/api/ask/history') return send(200, bot.askHistory());
      if (req.method === 'GET' && url.pathname === '/api/activity') return send(200, activity.list(300));
      if (req.method === 'GET' && url.pathname === '/api/task') return send(200, await bot.task(url.searchParams.get('id') || ''));
      if (req.method === 'GET' && url.pathname === '/api/chat') return send(200, await bot.chat(url.searchParams.get('id') || ''));
      if (req.method === 'GET' && url.pathname === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write('retry: 3000\n\n');
        const off = activity.subscribe((item) => res.write(`data: ${JSON.stringify(item)}\n\n`));
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
        req.on('close', () => {
          off();
          clearInterval(ping);
        });
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/uploads/')) {
        const file = bot.uploadPath(decodeURIComponent(url.pathname.slice('/uploads/'.length)));
        if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Not found');
        res.writeHead(200, { 'Content-Type': file.endsWith('.png') ? 'image/png' : file.endsWith('.webp') ? 'image/webp' : 'image/jpeg', 'Cache-Control': 'no-store' });
        return fs.createReadStream(file).pipe(res);
      }
      if (req.method === 'GET' && url.pathname.startsWith('/packs/')) {
        const file = bot.packPath(decodeURIComponent(url.pathname.slice('/packs/'.length)));
        if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Not found');
        res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.png') ? 'image/png' : 'application/pdf', 'Content-Disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename="${String(url.searchParams.get('name') || path.basename(file)).replace(/[^\w .()-]+/g, '_').slice(0, 120)}"`, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'" });
        return fs.createReadStream(file).pipe(res);
      }

      if (req.method === 'POST') {
        const body = await readBody(req, ['/api/ask', '/api/tasks/send'].includes(url.pathname) ? 40_000_000 : 1_000_000);
        const routes = {
          '/api/approve': () => bot.approve(Number(body.n), String(body.text ?? '✅'), body.call && typeof body.call === 'object' ? body.call : null),
          '/api/skip': () => bot.skip(Number(body.n)),
          '/api/rewrite': () => bot.rewrite(Number(body.n), body.text, body.prompt),
          '/api/mode': () => bot.setMode(String(body.mode)),
          '/api/search-engine': () => bot.setSearchEngine(String(body.engine)),
          '/api/open-chat': () => bot.openInWhatsApp(String(body.chatId || '')),
          '/api/stage': () => bot.setStage(String(body.chatId || ''), String(body.stage || '')),
          '/api/search': () => bot.search(String(body.chatId), body.engine ? String(body.engine) : undefined),
          '/api/search/stop': () => bot.stopSearch(String(body.id || ''), body.chatId ? String(body.chatId) : ''),
          '/api/client': () => bot.saveClient(body),
          '/api/client/remove': () => bot.removeClient(String(body.chatId)),
          '/api/diagnostics': () => bot.diagnostics(),
          '/api/test-email': () => bot.testEmail(),
          '/api/enquiry/sign-in': () => bot.enquirySignIn(),
          '/api/enquiry/check': () => bot.enquiryCheck(),
          '/api/tasks/enquire': () => bot.taskEnquire(String(body.id || ''), body.deal),
          '/api/tasks/do': () => bot.taskDo(String(body.id || ''), body.sendToClient),
          '/api/tasks/do-all': () => bot.taskDoAll(),
          '/api/fix': () => bot.fix(String(body.action), body),
          '/api/person': () => bot.savePerson(body),
          '/api/person/remove': () => bot.removePerson(String(body.id)),
          '/api/match': () => bot.matchAction({ id: String(body.id), action: String(body.action) }),
          '/api/scan': () => bot.scanNetwork(),
          '/api/linkedin': () => bot.linkedinSet({ enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined, replyToEveryone: typeof body.replyToEveryone === 'boolean' ? body.replyToEveryone : undefined }),
          '/api/linkedin/connect': () => bot.linkedinConnect(),
          '/api/linkedin/check': () => bot.linkedinCheck(),
          '/api/linkedin/show': () => bot.linkedinShow(),
          '/api/ask': () => bot.ask(body.text, body.images),
          '/api/full-pack': () => bot.sendFullPack(String(body.chatId), body.index),
          '/api/run-messages': () => bot.runMessages(),
          '/api/follow-through': () => bot.followThrough(body.days),
          '/api/learn-clients': () => bot.learnClients(),
          '/api/tasks/send': () => bot.taskSend(String(body.id || ''), body),
          '/api/tasks/done': () => bot.taskDone(String(body.id || '')),
          '/api/tasks/pdf': () => bot.taskPdf(String(body.id || '')),
          '/api/tasks/email-draft': () => bot.taskEmailDraft(String(body.id || ''), body.deal),
          '/api/tasks/email-send': () => bot.taskEmailSend(String(body.id || ''), body),
          '/api/tasks/notes': () => bot.taskNotes(String(body.id || ''), body.notes, body.called),
          '/api/tasks/add': () => bot.taskAdd(String(body.chatId || ''), body.text),
          '/api/drive-folder': () => bot.driveFolder(String(body.chatId || ''), !!body.send),
          '/api/events/add': () => bot.addEvent(body),
          '/api/events/remove': () => bot.removeEvent(String(body.id || '')),
          '/api/fb/group': () => bot.fbSaveGroup(body),
          '/api/fb/group/remove': () => bot.fbRemoveGroup(String(body.id)),
          '/api/fb/write': () => bot.fbWrite(String(body.id)),
          '/api/fb/posted': () => bot.fbPosted(String(body.id), String(body.text || '')),
          '/api/fb/contact': () => bot.fbSetContact(String(body.line || '')),
        };
        const route = routes[url.pathname];
        if (!route) throw new HttpError(404, 'Not found');
        return send(200, (await route()) ?? { ok: true });
      }
      throw new HttpError(404, 'Not found');
    } catch (err) {
      if (!err.status) log.error('Dashboard error:', err);
      send(err.status || 500, { error: err.status ? err.message : `Something went wrong: ${err.message}` });
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') log.error(`Dashboard: port ${port} is already in use, so the dashboard isn't available. Set "dashboard": { "port": … } in the config to use another.`);
    else log.error('Dashboard error:', err.message);
  });
  server.listen(port, '127.0.0.1', () => log.log(`Dashboard: http://localhost:${port}`));
  return server;
}

export { HttpError };
