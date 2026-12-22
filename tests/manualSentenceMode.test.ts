import { test, type TestContext } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { renderMarkdownHtml } from '../src/markdown/render';

const script = (file: string) => readFileSync(join(__dirname, '..', 'media', file), 'utf8');

test('preserves local Markdown and HTML images and strips remote image sources', () => {
  const html = renderMarkdownHtml('![diagram](./figure.png)\n\n<img src="fig%202.png" onerror="alert(1)">\n\n![remote](https://example.com/pixel)');
  const doc = new JSDOM(html).window.document;
  assert.deepEqual([...doc.images].map(img => img.getAttribute('src')), ['./figure.png', 'fig%202.png', null]);
  assert.equal(doc.querySelector('[onerror]'), null);
});

function reader(t: TestContext, markdown: string, engine = 'edge', review = false, nativeMac = false) {
  const dom = new JSDOM('<div id="app"></div>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const messages: { type: string; id: number; gen: number; text: string; destination?: string }[] = [];
  const players: FakeAudio[] = [];
  const utterances: SpeechSynthesisUtterance[] = [];
  let speaking = false;
  class FakeAudio extends window.EventTarget {
    paused = true;
    src = '';
    constructor() {
      super();
      players.push(this);
    }
    play() {
      assert.ok(players.every((player) => player === this || player.paused));
      this.paused = false;
      this.dispatchEvent(new window.Event('playing'));
      return Promise.resolve();
    }
    pause() { this.paused = true; }
    removeAttribute() { this.src = ''; }
    finish() {
      this.paused = true;
      this.dispatchEvent(new window.Event('ended'));
    }
  }
  Object.assign(window, {
    __nativeMac: nativeMac,
    Audio: FakeAudio,
    SpeechSynthesisUtterance: class {
      constructor(public text: string) {}
    },
    speechSynthesis: {
      getVoices: () => [{ lang: 'en-US', name: 'English', localService: true }],
      cancel: () => { speaking = false; },
      speak(u: SpeechSynthesisUtterance) {
        assert.equal(speaking, false);
        speaking = true;
        utterances.push(u);
        u.onstart?.(new window.Event('start') as unknown as SpeechSynthesisEvent);
      },
    },
    matchMedia: () => ({ matches: true }),
    ResizeObserver: class { observe() {} },
    acquireVsCodeApi: () => ({
      getState: () => ({}),
      postMessage: (m: typeof messages[number]) => messages.push(m),
    }),
  });
  window.URL.createObjectURL = () => 'blob:test';
  window.URL.revokeObjectURL = () => {};
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.eval(script('sentenceBreaks.js'));
  window.eval(script('reader.js'));

  const element = (id: string) => window.document.getElementById(id)!;
  const send = (data: object) => window.dispatchEvent(new window.MessageEvent('message', { data }));
  const key = (code: string, repeat = false) => element('manual-view').dispatchEvent(
    new window.KeyboardEvent('keydown', { code, repeat, bubbles: true, cancelable: true }),
  );
  const requests = () => messages.filter((m) => m.type === 'synth');
  const lastRequest = () => requests().at(-1)!;
  const reply = (request = lastRequest()) => {
    send({ ...request, type: 'audio', bytes: new Uint8Array([1, 2, 3]) });
    return players.at(-1)!;
  };
  send({ type: 'load', manual: !review, review, autoplay: false, html: renderMarkdownHtml(markdown), engine, locale: 'en-US' });
  return { key, element, requests, lastRequest, reply, players, send, utterances, messages };
}

test('Cmd-click follows standalone and inline links after sentence segmentation', t => {
  const r = reader(t, '[File](file.txt#L2)\n\nVisit [site](https://example.org) now.', 'browser', true, true);
  const doc = r.element('doc');
  const links = doc.querySelectorAll('a');
  assert.equal(links.length, 2);
  for (const link of links) {
    link.dispatchEvent(new doc.ownerDocument.defaultView!.MouseEvent('click', {bubbles:true, metaKey:true, cancelable:true}));
  }
  assert.deepEqual(r.messages.filter(m => m.type === 'openReaderLink').map(m => m.destination),
    ['file.txt#L2', 'https://example.org']);
  assert.equal(r.messages.some(m => m.type === 'nativeSpeak'), false);
});

test('default playback speaks table headers and cells in row order', t => {
  const markdown = 'Before.\n\n| Fruit | Count |\n| --- | --- |\n| **Apples** | 2 |\n| Pears | 3 |\n\nAfter.';
  const r = reader(t, markdown, 'browser', true, true);
  r.key('Space');
  assert.deepEqual(r.messages.filter(m => m.type === 'nativeSpeak').map(m => m.text),
    ['Before. Fruit Count Apples 2 Pears 3 After.']);
});

test('Space starts one native utterance across English bullets and pauses without restarting it', t => {
  const r = reader(t, '- Alpha beta.\n- Gamma delta.', 'browser', true, true);
  r.key('Space');
  const speech = r.messages.filter(m => m.type === 'nativeSpeak');
  assert.deepEqual(speech.map(m => m.text), ['Alpha beta. Gamma delta.']);
  r.key('Space', true);
  assert.equal(r.messages.filter(m => m.type === 'nativePause').length, 0);
  r.key('Space');
  assert.equal(r.messages.filter(m => m.type === 'nativePause').length, 1);
  r.key('Space');
  assert.equal(r.messages.filter(m => m.type === 'nativeResume').length, 1);
});

const scriptText = 'This is the first sentence. This is the **second** sentence. This is the [third](https://example.com) sentence. This is the fourth sentence. This is the fifth sentence.';

test('opening Review prepares every sentence once while playback stays paused', (t) => {
  const r = reader(t, scriptText, 'edge', true);
  for (let id = 0; id < 5; id++) {
    assert.deepEqual(r.requests().map(request => request.id), Array.from({ length: id + 1 }, (_, i) => i));
    r.reply();
  }
  assert.equal(r.requests().length, 5);
  assert.ok(r.players.every(player => player.paused));
});

test('manual completion waits ten seconds without fetching or playing the next sentence', async (t) => {
  const r = reader(t, scriptText);
  assert.equal(r.requests().length, 0);
  r.key('NumpadEnter');
  assert.equal(r.lastRequest().text, 'This is the first sentence.');
  const player = r.reply();
  assert.ok(r.element('manual-sentence').classList.contains('manual-speaking'));
  player.finish();
  await new Promise((resolve) => setTimeout(resolve, 10000));
  assert.equal(r.requests().length, 1);
  assert.equal(r.players.length, 2);
  assert.equal(r.element('manual-progress').textContent, '1 / 5');
  assert.equal(r.element('manual-sentence').textContent, 'This is the first sentence.');
  assert.ok(!r.element('manual-sentence').classList.contains('manual-speaking'));
});

test('key codes navigate, replay and ignore auto-repeat and the main Enter key', (t) => {
  const r = reader(t, scriptText);
  r.key('Space'); // beginning of document
  r.key('Numpad0');
  r.key('NumpadEnter');
  r.key('NumpadEnter', true);
  r.key('Enter');
  r.key('NumpadEnter');
  assert.equal(r.element('manual-progress').textContent, '2 / 5');
  r.key('Space');
  r.key('Numpad0');
  assert.deepEqual(r.requests().map((m) => m.id), [0, 0, 1, 0, 0]);
});

test('interruption rejects stale audio, completion and error callbacks', (t) => {
  const r = reader(t, scriptText);
  r.key('NumpadEnter');
  const first = r.lastRequest();
  const player = r.reply();
  r.key('NumpadEnter');
  assert.equal(player.paused, true);
  const next = r.lastRequest();
  r.key('Numpad0');
  r.reply(first);
  r.reply(next);
  assert.equal(r.players.length, 2);
  const replay = r.reply();
  player.finish();
  r.send({ ...next, type: 'audioError' });
  assert.equal(replay.paused, false);
  assert.equal(r.element('manual-sentence').textContent, 'This is the second sentence.');
  replay.finish();
  r.key('Numpad0');
  r.send({ ...r.lastRequest(), type: 'audioError' });
  assert.match(r.element('manual-status').textContent!, /Synthesis failed/);
  assert.equal(r.element('manual-progress').textContent, '2 / 5');
});

test('the reader traverses over 100 Markdown segments in order and stops at both boundaries', (t) => {
  const count = 121;
  const sentences = Array.from({ length: count - 1 }, (_, i) => `Sentence ${i + 1} ends here.`);
  const r = reader(t, '# Recording script\n\n' + sentences.join(' '));
  for (let i = 0; i < count + 1; i++) r.key('NumpadEnter');
  assert.equal(r.element('manual-progress').textContent, `${count} / ${count}`);
  assert.deepEqual(r.requests().slice(1).map((m) => m.text), sentences);
  assert.equal(r.requests().length, count);
  for (let i = 0; i < count; i++) r.key('Space');
  assert.equal(r.element('manual-progress').textContent, `1 / ${count}`);
  assert.deepEqual(r.requests().slice(count).map((m) => m.id), Array.from({ length: count - 1 }, (_, i) => count - 2 - i));
});

test('system voice stops on completion and ignores a replaced utterance for the same index', (t) => {
  const r = reader(t, scriptText, 'browser');
  r.key('NumpadEnter');
  r.key('Numpad0');
  const event = {} as SpeechSynthesisEvent;
  r.utterances[0].onend?.(event);
  assert.ok(r.element('manual-sentence').classList.contains('manual-speaking'));
  r.utterances[1].onend?.(event);
  assert.ok(!r.element('manual-sentence').classList.contains('manual-speaking'));
  assert.equal(r.utterances.length, 2);
  assert.equal(r.element('manual-progress').textContent, '1 / 5');
});

test('switching back restores continuous advancement', (t) => {
  const r = reader(t, scriptText);
  r.key('NumpadEnter');
  const manual = r.lastRequest();
  r.element('manual-toggle').click();
  const play = r.element('app').querySelector<HTMLButtonElement>('[data-act="toggle"]')!;
  play.click();
  const first = r.requests().at(-3)!; // continuous prefetches two additional sentences
  r.reply(manual);
  assert.equal(r.players[0].paused, true);
  r.reply(first).finish();
  assert.match(r.element('doc').querySelector('.speaking')!.textContent!, /second sentence/);
});
