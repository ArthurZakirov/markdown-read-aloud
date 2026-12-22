import { fileURLToPath } from 'node:url';

// Also validate in the host, since webview messages are untrusted.
export function parseLink(value: string) {
  try {
    if (/[\x00-\x1f\\]|^\/\//.test(value)) return;
    if (/^(https?:\/\/|mailto:)/i.test(value)) {
      return { kind: 'external' as const, url: new URL(value).href };
    }
    const [path, fragment] = value.split('#');
    const file = /^file:\/\/\//i.test(path)
      ? fileURLToPath(path)
      : decodeURIComponent(path.split('?')[0]);

    if (!file || /[\x00-\x1f\\]|^\/\/|^[a-z][a-z\d+.-]*:/i.test(file)) return;

    const line = Number(/^L([1-9]\d*)/i.exec(fragment ?? '')?.[1]);
    return { kind: 'file' as const, file, line: Number.isSafeInteger(line) ? line : undefined };
  } catch {
    return;
  }
}
