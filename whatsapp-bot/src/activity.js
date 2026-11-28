// A running log of everything the bot does, kept in a file per profile and streamed to the dashboard.
import fs from 'node:fs';

const KEEP = 500;

export function createActivity(file) {
  let items = [];
  try {
    items = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .slice(-KEEP)
      .map((l) => JSON.parse(l));
  } catch {
    // no log yet
  }
  const subscribers = new Set();
  let id = items.at(-1)?.id ?? 0;
  let writes = 0;

  return {
    /** type: in | out | draft | approved | alert | search | pack | client | error | system */
    log(type, text, extra = {}) {
      const item = { id: ++id, at: new Date().toISOString(), type, text: String(text).slice(0, 2000), ...extra };
      items.push(item);
      if (items.length > KEEP) items = items.slice(-KEEP);
      try {
        fs.appendFileSync(file, JSON.stringify(item) + '\n');
        // Keep the file from growing forever: rewrite it with the recent items now and then.
        if (++writes % 200 === 0) fs.writeFileSync(file, items.map((i) => JSON.stringify(i)).join('\n') + '\n');
      } catch {
        // logging must never break the bot
      }
      for (const fn of subscribers) {
        try {
          fn(item);
        } catch {
          subscribers.delete(fn);
        }
      }
      return item;
    },
    list: (n = 200) => items.slice(-n),
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
  };
}
