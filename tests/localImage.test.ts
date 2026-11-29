import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLocalImage } from '../src/player/localImage';
import { renderMarkdownHtml } from '../src/markdown/render';

test('loads a local image and refuses external URLs and symlinks outside the document roots', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'reader-images-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const root = join(dir, 'doc');
  await mkdir(root);
  await writeFile(join(root, 'test image.png'), 'image');
  await writeFile(join(dir, 'outside.png'), 'outside');
  await symlink(join(dir, 'outside.png'), join(root, 'link.png'));
  assert.equal(await readLocalImage('test%20image.png', root, []), 'data:image/png;base64,aW1hZ2U=');
  for (const src of ['https://example.org/image.png', '//example.org/image.png', '../outside.png', 'link.png']) {
    assert.equal(await readLocalImage(src, root, []), undefined);
  }
});

test('remote links retain their label without a navigation target', () => {
  const html = renderMarkdownHtml('[documentation](https://example.org) and [section](#section)');
  assert.match(html, />documentation<\/a>/);
  assert.doesNotMatch(html, /href="https:/);
  assert.match(html, /title="Destination \(offline\): https:\/\/example.org"/);
  assert.match(html, /href="#section"/);
});

test('embedded raster images survive sanitization and local Markdown links use reader navigation', () => {
  const html = renderMarkdownHtml('<img src="data:image/png;base64,iVBORw0KGgo=">\n\n[Notes](notes.md)');
  assert.match(html, /src="data:image\/png;base64,iVBORw0KGgo="/);
  assert.match(html, /data-local-link="notes.md"/);
});
