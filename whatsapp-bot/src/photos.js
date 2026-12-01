// Pre-NDA photos: before a listing photo goes to a client, any estate agent logo, watermark, name,
// phone number or web address in it is found by the AI and blurred out, so the client can't find
// the agent or the listing. Results are kept on disk, so each photo is only checked once.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createPhotoCleaner({ config, findWatermarks, getBrowser, dir, log = console }) {
  fs.mkdirSync(dir, { recursive: true });
  const key = (src) => crypto.createHash('sha1').update(src).digest('hex');

  async function blur(src, marks) {
    const browser = getBrowser();
    if (!browser) throw new Error('no browser to edit the photo with');
    const page = await browser.newPage();
    try {
      return await page.evaluate(
        async ({ src, marks }) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          for (const m of marks) {
            // a little extra round each mark, then pixelate and blur it so nothing can be read
            const pad = 0.25;
            const x = Math.max(0, (m.x - m.w * pad) * c.width), y = Math.max(0, (m.y - m.h * pad) * c.height);
            const w = Math.min(c.width - x, m.w * (1 + 2 * pad) * c.width), h = Math.min(c.height - y, m.h * (1 + 2 * pad) * c.height);
            if (w < 2 || h < 2) continue;
            const small = document.createElement('canvas');
            small.width = Math.max(1, Math.round(w / 24));
            small.height = Math.max(1, Math.round(h / 24));
            small.getContext('2d').drawImage(c, x, y, w, h, 0, 0, small.width, small.height);
            g.save();
            g.filter = 'blur(6px)';
            g.imageSmoothingEnabled = true;
            g.drawImage(small, 0, 0, small.width, small.height, x, y, w, h);
            g.restore();
          }
          return c.toDataURL('image/jpeg', 0.88);
        },
        { src, marks },
      );
    } finally {
      await page.close().catch(() => {});
    }
  }

  /** The photo with any agent marks blurred (or as it was, if it has none). */
  async function clean(src) {
    if (config().photos?.removeWatermarks === false || !/^data:image\//.test(String(src))) return src;
    const file = path.join(dir, `${key(src)}.txt`);
    try {
      const saved = fs.readFileSync(file, 'utf8');
      return saved === 'clean' ? src : saved;
    } catch {}
    try {
      const marks = await findWatermarks({ config: config(), image: src });
      const out = marks.length ? await blur(src, marks) : src;
      fs.writeFileSync(file, marks.length ? out : 'clean');
      if (marks.length) log.log?.(`Blurred ${marks.length} agent mark(s) in a photo: ${marks.map((m) => m.what).join(', ')}`);
      return out;
    } catch (err) {
      // If the check can't run, the photo is NOT sent as it is: the caller is told it isn't safe.
      log.error?.(`Photo check failed: ${err.message}`);
      throw new Error(`couldn't check a photo for agent logos (${err.message})`);
    }
  }

  /** Clean several photos, a few at a time. */
  async function cleanAll(list) {
    const out = new Array(list.length);
    let i = 0;
    const worker = async () => {
      while (i < list.length) {
        const n = i++;
        out[n] = await clean(list[n]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
    return out;
  }

  return { clean, cleanAll };
}
