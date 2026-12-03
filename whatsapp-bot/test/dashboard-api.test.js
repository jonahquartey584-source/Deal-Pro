import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Every dashboard route calls bot.<name>(): each of those must exist in bot.js, or the button breaks.
test('every dashboard button has its code in the bot', () => {
  const bot = fs.readFileSync(new URL('../bot.js', import.meta.url), 'utf8');
  const api = bot.slice(bot.indexOf('const dashboardApi = {'));
  const used = [...new Set([...fs.readFileSync(new URL('../src/dashboard.js', import.meta.url), 'utf8').matchAll(/bot\.(\w+)\(/g)].map((m) => m[1]))];
  const missing = used.filter((n) => !new RegExp(`\\n  (async )?${n}\\(`).test(api));
  assert.deepEqual(missing, []);
});

// npm run update only downloads files listed in FILES: a new file missing from it breaks the bot after an update.
test('every code file is in FILES, so updates include it', () => {
  const listed = new Set(fs.readFileSync(new URL('../FILES', import.meta.url), 'utf8').split('\n').map((l) => l.trim()));
  const dirs = ['src', 'scripts', 'dashboard'];
  const files = [...fs.readdirSync(new URL('..', import.meta.url)).filter((f) => f.endsWith('.js')), ...dirs.flatMap((d) => fs.readdirSync(new URL(`../${d}`, import.meta.url)).map((f) => `${d}/${f}`))];
  assert.deepEqual(files.filter((f) => !listed.has(f)), []);
});
