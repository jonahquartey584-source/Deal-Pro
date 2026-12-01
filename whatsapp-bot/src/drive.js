// Google Drive, through the Google Drive app on this Mac ("Google Drive for desktop").
// The bot makes folders inside one Drive folder (default "Deal Pro clients") in the synced
// "My Drive"; Drive uploads them by itself. Set that one folder to "Anyone with the link can view"
// once, and every folder the bot makes inside it can be opened from the link the bot sends.
// The link comes from the Drive app itself (each synced item carries its Drive ID).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const ID_ATTR = 'com.google.drivefs.item-id#S';
const safeName = (s) => String(s || '').replace(/[/\\:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Folder';

export function createDrive({ getConfig }) {
  const cfg = () => getConfig().drive ?? {};

  /** The synced "My Drive" folder(s) on this Mac. */
  function myDrives() {
    const base = path.join(os.homedir(), 'Library', 'CloudStorage');
    try {
      return fs
        .readdirSync(base)
        .filter((d) => d.startsWith('GoogleDrive'))
        .map((d) => [path.join(base, d, 'My Drive'), path.join(base, d, 'Il mio Drive'), path.join(base, d, 'Mon Drive')].find((p) => fs.existsSync(p)))
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  /** The folder the bot works in (made if it isn't there yet). */
  function root() {
    if (cfg().enabled === false) return null;
    if (cfg().folder && fs.existsSync(cfg().folder)) return cfg().folder;
    const drives = myDrives();
    if (!drives.length) return null;
    const drive = (cfg().account && drives.find((d) => d.includes(cfg().account))) || drives[0];
    const dir = path.join(drive, safeName(cfg().folderName || 'Deal Pro clients'));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  const readId = (p) =>
    new Promise((resolve) => execFile('xattr', ['-p', ID_ATTR, p], { timeout: 5000 }, (err, out) => resolve(err ? null : String(out).trim() || null)));

  /** The Drive link of a synced folder or file (waits for Drive to upload it). */
  async function linkFor(p, waitMs = 120_000) {
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      const id = await readId(p);
      if (id && !id.startsWith('local')) return fs.statSync(p).isDirectory() ? `https://drive.google.com/drive/folders/${id}` : `https://drive.google.com/file/d/${id}/view`;
      await new Promise((r) => setTimeout(r, 3000));
    }
    return null;
  }

  /**
   * Make a folder in Drive with these files ([{ name: 'Deal 1 - Coventry/photo-1.jpg', data: Buffer }]).
   * Returns { dir, name, link } (link is null if Drive hasn't uploaded it in time).
   */
  async function makeFolder(name, files = [], { waitMs = 120_000 } = {}) {
    const base = root();
    if (!base) throw new Error("Google Drive isn't set up on this Mac: install Google Drive for desktop and sign in (see the handbook).");
    let dirName = safeName(name);
    for (let i = 2; fs.existsSync(path.join(base, dirName)); i++) dirName = `${safeName(name)} (${i})`;
    const dir = path.join(base, dirName);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) {
      const parts = String(f.name).split('/').map(safeName);
      const target = path.join(dir, ...parts);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.data);
    }
    return { dir, name: dirName, link: await linkFor(dir, waitMs) };
  }

  return {
    makeFolder,
    linkFor,
    status: () => {
      const drives = myDrives();
      let r = null;
      try {
        r = root();
      } catch {}
      return { enabled: cfg().enabled !== false, installed: drives.length > 0, root: r, folderName: safeName(cfg().folderName || 'Deal Pro clients') };
    },
  };
}
