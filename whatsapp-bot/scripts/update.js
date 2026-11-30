// Update the bot to the latest version: npm run update
// Downloads every file of the latest version (listed in FILES), keeps all your own data
// (settings, learned style, clients, network, login), then installs any new packages.
// It never touches files that aren't part of the bot itself.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dns from 'node:dns';

// Some home networks advertise IPv6 but can't use it, which makes downloads fail with "fetch failed".
dns.setDefaultResultOrder('ipv4first');

const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'jonahquartey584-source/Deal-Pro';
const BRANCH = 'claude/keen-cerf-1ok1pd';
let BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/whatsapp-bot`;

// GitHub caches files by branch name for a few minutes, so look up the exact latest commit
// and download from that (always the newest files).
async function pinLatestCommit() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(BRANCH)}`, { headers: { Accept: 'application/vnd.github.sha' }, signal: AbortSignal.timeout(15_000) });
    const sha = (await res.text()).trim();
    if (res.ok && /^[0-9a-f]{40}$/.test(sha)) BASE = `https://raw.githubusercontent.com/${REPO}/${sha}/whatsapp-bot`;
  } catch {
    // fall back to the branch name
  }
}

async function get(file) {
  // A few tries, so a brief Wi-Fi blip doesn't stop the update.
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${BASE}/${file}?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`${file}: download failed (${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (attempt >= 4) {
        const cause = err.cause?.code || err.cause?.message;
        throw new Error(`${err.message}${cause ? ` (${cause})` : ''} while downloading ${file}`);
      }
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
}

const current = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();

try {
  await pinLatestCommit();
  const latest = JSON.parse((await get('package.json')).toString()).version;
  const files = (await get('FILES')).toString().split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!files.includes('bot.js')) throw new Error('the file list looks wrong, nothing was changed');

  console.log(`You're on version ${current}. Latest is ${latest}. Downloading ${files.length} files…`);
  // Download everything first, so a failed download never leaves a half-updated bot.
  const downloaded = [];
  for (const f of files) {
    if (f.includes('..') || path.isAbsolute(f)) throw new Error(`unexpected file name ${f}`);
    if (/\.(json|jsonl)$/.test(f) && !/^(package(-lock)?|.*\.example)\.json$/.test(path.basename(f))) throw new Error(`the update tried to replace your data file ${f}; nothing was changed`);
    downloaded.push([f, await get(f)]);
  }
  // A copy of all your data first (clients, alerts, memory, settings, chats with the bot…), so an
  // update can never lose anything. Kept in the "backups" folder (the last 10 updates).
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const backupDir = path.join(here, 'backups', stamp);
  fs.mkdirSync(backupDir, { recursive: true });
  let backedUp = 0;
  for (const f of fs.readdirSync(here)) {
    if (!/\.(json|jsonl)$/.test(f) || /^package(-lock)?\.json$/.test(f) || /\.example\.json$/.test(f)) continue;
    fs.copyFileSync(path.join(here, f), path.join(backupDir, f));
    backedUp++;
  }
  const old = fs.readdirSync(path.join(here, 'backups')).sort();
  for (const d of old.slice(0, Math.max(0, old.length - 10))) fs.rmSync(path.join(here, 'backups', d), { recursive: true, force: true });
  console.log(`Backed up ${backedUp} data files to backups/${stamp}`);
  for (const [f, data] of downloaded) {
    const dest = path.join(here, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  console.log('Installing packages…');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: here, stdio: 'inherit' });
  console.log(`\nUpdated ✅  ${current} → ${latest}`);
  console.log('Your settings, style, clients and WhatsApp login were kept.');
  console.log('If the bot is running, restart it: Ctrl + C in its window, then npm run show -- business');
} catch (err) {
  console.error(`\nUpdate didn't work: ${err.message}`);
  console.error('Check your internet connection and try again. Nothing was changed unless it said "Updated".');
  process.exit(1);
}
