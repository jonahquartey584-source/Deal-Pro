// Stop the separate WhatsApp connection (it normally keeps running while the bot restarts/updates).
//   npm run stop-whatsapp -- business
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = (process.argv[2] || '').toLowerCase();
const hostFile = path.join(here, `.wa-host${profile ? `.${profile}` : ''}.json`);
try {
  const h = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
  process.kill(h.pid, 'SIGTERM');
  console.log(`Stopped the WhatsApp connection (process ${h.pid}). WhatsApp stays linked; it reconnects next time you start the bot.`);
} catch {
  console.log(`The WhatsApp connection for ${profile || 'this profile'} isn't running.`);
}
