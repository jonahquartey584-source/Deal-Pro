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
