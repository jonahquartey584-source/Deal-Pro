import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('drive: makes the client folder with subfolders inside the synced My Drive', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'drive-'));
  fs.mkdirSync(path.join(home, 'Library', 'CloudStorage', 'GoogleDrive-me@example.com', 'My Drive'), { recursive: true });
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    const { createDrive } = await import('../src/drive.js');
    const drive = createDrive({ getConfig: () => ({}) });
    assert.equal(drive.status().installed, true);
    const made = await drive.makeFolder('Elena (Skye) - 1 Dec', [{ name: 'Deal 1 - Coventry/photo 1.jpg', data: Buffer.from('x') }], { waitMs: 10 });
    assert.ok(fs.existsSync(path.join(home, 'Library/CloudStorage/GoogleDrive-me@example.com/My Drive/Deal Pro clients/Elena (Skye) - 1 Dec/Deal 1 - Coventry/photo 1.jpg')));
    assert.equal(made.link, null); // no Drive app here, so no link
    const again = await drive.makeFolder('Elena (Skye) - 1 Dec', [], { waitMs: 10 });
    assert.equal(again.name, 'Elena (Skye) - 1 Dec (2)');
  } finally {
    process.env.HOME = before;
  }
});
