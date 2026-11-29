import { open, realpath } from 'node:fs/promises';
import * as path from 'node:path';

const types: Record<string, string> = {
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif',
  '.webp':'image/webp', '.svg':'image/svg+xml', '.avif':'image/avif', '.bmp':'image/bmp', '.ico':'image/x-icon',
};

export async function readLocalImage(src: string, directory: string, folders: string[]) {
  if (!src || /[\\\x00-\x1f]/.test(src) || src.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(src)) return;
  try {
    const decoded = decodeURIComponent(src.split(/[?#]/, 1)[0]);
    if (decoded.startsWith('//') || decoded.includes('\\')) return;

    const file = await realpath(path.resolve(directory, decoded));
    const mime = types[path.extname(file).toLowerCase()];
    if (!mime) return;

    const roots = await Promise.all([directory, ...folders].map(root => realpath(root).catch(() => undefined)));
    if (!roots.some(root => root && file.startsWith(root.endsWith(path.sep) ? root : root + path.sep))) return;

    const handle = await open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return;
      return 'data:' + mime + ';base64,' + (await handle.readFile()).toString('base64');
    } finally {
      await handle.close();
    }
  } catch {
    return;
  }
}
