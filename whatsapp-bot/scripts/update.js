// Update the bot to the latest version: npm run update
// Downloads every file of the latest version (listed in FILES), keeps all your own data
// (settings, learned style, clients, network, login), then installs any new packages.
// It never touches files that aren't part of the bot itself.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  const res = await fetch(`${BASE}/${file}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${file}: download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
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
    downloaded.push([f, await get(f)]);
  }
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
