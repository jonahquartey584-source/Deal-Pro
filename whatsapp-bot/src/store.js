// Safe saving for the bot's own data files (clients, alerts, network, style…).
// Each save goes to a temporary file that is then swapped in, so a crash, Ctrl + C or an update
// mid-save can never leave a half-written (empty) file. The previous version is kept as .bak and
// is used automatically if the main file is ever unreadable.
import fs from 'node:fs';
import path from 'node:path';

export function loadJson(file, fallback) {
  for (const f of [file, `${file}.bak`]) {
    try {
      const data = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (f !== file) console.error(`${path.basename(file)} was unreadable, restored it from the backup.`);
      return data;
    } catch {
      // missing or damaged: try the backup
    }
  }
  return fallback;
}

export function saveJson(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 2) fs.copyFileSync(file, `${file}.bak`);
  } catch {
    // no backup this time
  }
  fs.renameSync(tmp, file);
}
