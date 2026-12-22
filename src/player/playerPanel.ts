import * as vscode from 'vscode';
import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readLocalImage } from './localImage';
import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Gender } from '../types';
import { renderMarkdownHtml } from '../markdown/render';
import { parseLink } from '../markdown/parseLink';
import { detectLocale } from '../languageDetector';
import {
  allCuratedLocales,
  curatedPair,
  displayName,
  getVoice,
  localeDisplay,
  pickVoice,
  voicesForLocale,
} from '../voices';

function nonce(): string {
  // CSP nonces must come from a cryptographically secure source
  return crypto.randomBytes(32).toString('base64url');
}

const FONT_FILES: Record<string, [string, number, 'normal' | 'italic']> = {
  'inter-latin-400-normal.woff2': ['Inter', 400, 'normal'],
  'inter-latin-500-normal.woff2': ['Inter', 500, 'normal'],
  'inter-latin-600-normal.woff2': ['Inter', 600, 'normal'],
  'inter-latin-700-normal.woff2': ['Inter', 700, 'normal'],
  'literata-latin-400-normal.woff2': ['Literata', 400, 'normal'],
  'literata-latin-400-italic.woff2': ['Literata', 400, 'italic'],
  'literata-latin-600-normal.woff2': ['Literata', 600, 'normal'],
  'literata-latin-700-normal.woff2': ['Literata', 700, 'normal'],
  'atkinson-hyperlegible-latin-400-normal.woff2': ['Atkinson Hyperlegible', 400, 'normal'],
  'atkinson-hyperlegible-latin-400-italic.woff2': ['Atkinson Hyperlegible', 400, 'italic'],
  'atkinson-hyperlegible-latin-700-normal.woff2': ['Atkinson Hyperlegible', 700, 'normal'],
  'ibm-plex-mono-latin-400-normal.woff2': ['IBM Plex Mono', 400, 'normal'],
  'ibm-plex-mono-latin-500-normal.woff2': ['IBM Plex Mono', 500, 'normal'],
};

const POSITIONS_KEY = 'markdownReadAloudLocal.positions';
const PREFS_KEY = 'markdownReadAloudLocal.readerPrefs';
const MAX_POSITIONS = 24;


interface StoredPosition {
  idx: number;
  total: number;
  text: string;
  ts: number;
}

export interface OpenOptions {
  docUri?: vscode.Uri;
  manual?: boolean;
  review?: boolean;
  /** character offset in `source` to start reading from (read-from-cursor) */
  startOffset?: number;
  isSelection?: boolean;
  /** 1-based line in the original document where `source` starts (selection reads) */
  baseLine?: number;
}

/**
 * The reader webview: renders the Markdown document as clean prose and reads it
 * aloud with sentence-synced highlighting. The webview owns segmentation and
 * playback with installed system voices. The host renders the document.
 *
 * Kept the class name + `current`/`control()` so the command layer is unchanged.
 */
export class PlayerPanel {
  private nativeSpeech?: ChildProcessWithoutNullStreams;
  static current: PlayerPanel | undefined;
  private static speaking: PlayerPanel | undefined;
  static get playbackTarget() { return PlayerPanel.speaking ?? PlayerPanel.current; }
  private static commandPanel: PlayerPanel | undefined;
  private static readonly viewType = 'markdownReadAloudLocal.reader';
  private static status: vscode.StatusBarItem | undefined;

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly context: vscode.ExtensionContext;
  private disposables: vscode.Disposable[] = [];
  private disposed = false;


  private docLocale = 'en-US';
  private activeLocale = 'en-US'; // language the manual voice/locale picker operates on
  private currentVoice = '';
  private gender: Gender = 'female';
  private autoLang = true; // detect language per sentence (vs. one fixed voice)

  private docUri: vscode.Uri | undefined;
  private docTitle = '';
  private baseLine = 1;
  private isSelection = false;
  private lastLoad: any = null;
  private readyCount = 0;
  private manualMode = false;
  private cameraView = false;
  private cameraViewTransition = false;
  private cameraViewMaximizedGroup = false;

  /** Where the reader opens: a split column next to the document, or the active editor group. */
  private static openColumn(): vscode.ViewColumn {
    const where = vscode.workspace.getConfiguration('markdownReadAloudLocal').get<string>('openLocation', 'beside');
    return where === 'active' ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside;
  }

  static show(context: vscode.ExtensionContext, review = false): PlayerPanel {
    const column = review ? vscode.ViewColumn.Active : PlayerPanel.openColumn();
    if (PlayerPanel.commandPanel) {
      PlayerPanel.commandPanel.panel.reveal(column, true);
      PlayerPanel.current = PlayerPanel.commandPanel;
      return PlayerPanel.commandPanel;
    }
    const roots = [vscode.Uri.joinPath(context.extensionUri, 'media'), vscode.Uri.joinPath(context.extensionUri, 'dist')];
    const panel = vscode.window.createWebviewPanel(
      PlayerPanel.viewType,
      vscode.l10n.t('Read Aloud'),
      { viewColumn: column, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: roots,
      }
    );
    PlayerPanel.current = new PlayerPanel(panel, context);
    PlayerPanel.commandPanel = PlayerPanel.current;
    return PlayerPanel.current;
  }

  static openReviewEditor(context: vscode.ExtensionContext, doc: vscode.TextDocument, panel: vscode.WebviewPanel) {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(context.extensionUri, 'media'),
        vscode.Uri.joinPath(context.extensionUri, 'dist'),
      ],
    };
    const reader = new PlayerPanel(panel, context, true);
    if (panel.active) PlayerPanel.current = reader;
    reader.open(doc.getText(), doc.uri.path.split('/').pop() || doc.fileName, { docUri: doc.uri, review: true });
  }

  private constructor(panel: vscode.WebviewPanel, context: vscode.ExtensionContext, private readonly customEditor = false) {
    const nativeMermaid = vscode.extensions.getExtension('vscode.mermaid-markdown-features');
    if (nativeMermaid) panel.webview.options = {
      ...panel.webview.options,
      localResourceRoots: [...(panel.webview.options.localResourceRoots ?? []), vscode.Uri.joinPath(nativeMermaid.extensionUri, 'markdown-preview-out')],
    };
    this.panel = panel;
    this.context = context;
    this.extensionUri = context.extensionUri;
    const cfg = vscode.workspace.getConfiguration('markdownReadAloudLocal');
    this.gender = cfg.get<Gender>('preferredGender', 'female');
    this.autoLang = cfg.get<boolean>('perParagraphLanguage', false);
    this.panel.webview.html = this.getHtml(this.panel.webview);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.onDidChangeViewState(() => {
      if (panel.active && PlayerPanel.current !== this) {
        PlayerPanel.current = this;
        this.updateStatus(this.playing);
      }
    }, null, this.disposables);
    this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.disposables);
    // live re-render while the source document is edited (like the built-in preview)
    vscode.workspace.onDidChangeTextDocument((e) => this.onDocChanged(e), null, this.disposables);
  }

  private updateTimer: NodeJS.Timeout | undefined;

  private onDocChanged(e: vscode.TextDocumentChangeEvent) {
    if (!this.docUri || this.isSelection || !this.lastLoad) return;
    if (e.document.uri.toString() !== this.docUri.toString()) return;
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.updateTimer = setTimeout(() => {
      this.updateTimer = undefined;
      if (this.disposed || !this.docUri) return;
      const html = renderMarkdownHtml(e.document.getText());
      this.lastLoad.html = html; // keep iframe-reload resends fresh
      this.post({ type: 'update', html });
    }, 400);
  }

  // ---- public API used by the commands ------------------------------------

  /** Render a document (or selection) into the reader and start it. */
  open(source: string, title: string, opts: OpenOptions = {}) {
    const cfg = vscode.workspace.getConfiguration('markdownReadAloudLocal');
    this.manualMode = !!opts.manual;
    const fallback = cfg.get<string>('fallbackLanguage', 'en-US');
    const autoDetect = cfg.get<boolean>('autoDetectLanguage', true);
    this.gender = cfg.get<Gender>('preferredGender', 'female');
    this.autoLang = cfg.get<boolean>('perParagraphLanguage', false);
    this.docLocale = autoDetect ? detectLocale(source, fallback).locale : fallback;
    this.activeLocale = this.docLocale;
    this.currentVoice = pickVoice(this.docLocale, this.gender, this.overrides());

    this.docUri = opts.docUri;
    this.docTitle = title;
    this.baseLine = opts.baseLine ?? 1;
    this.isSelection = !!opts.isSelection;

    const docKey = opts.docUri && !opts.isSelection ? opts.docUri.toString() : '';
    const anchorText = typeof opts.startOffset === 'number' ? anchorFrom(source, opts.startOffset) : undefined;
    const resume = docKey && !anchorText ? this.positions()[docKey] : undefined;

    const html = renderMarkdownHtml(source);
    this.panel.title = title;
    if (!this.customEditor) this.panel.reveal(opts.review ? vscode.ViewColumn.Active : PlayerPanel.openColumn(), !opts.manual && !opts.review);
    this.lastLoad = {
      type: 'load',
      html,
      title,
      docKey,
      engine: 'browser',
      rate: cfg.get<number>('speed', 3),
      volume: cfg.get<number>('volume', 1),
      settings: {
        codeBlocks: cfg.get<string>('codeBlocks', 'announce'),
        tables: cfg.get<string>('tables', 'read'),
        announceHeadings: cfg.get<boolean>('announceHeadings', false),
        highlight: cfg.get<boolean>('highlightWhileReading', true),
      },
      prefs: this.context.globalState.get(PREFS_KEY) ?? null,
      resume: resume ? { idx: resume.idx, total: resume.total, text: resume.text } : null,
      anchorText: anchorText ?? null,
      autoplay: !opts.manual && !opts.review,
      review: !!opts.review,
      manual: !!opts.manual,
      ...this.voiceUiPayload(),
    };
    if (this.readyCount) this.post(this.lastLoad);
    this.updateStatus(false);
  }

  control(action: 'playpause' | 'play' | 'stop') {
    this.post({ type: 'control', action });
  }

  private async setCameraView(enabled: boolean) {
    if (this.cameraViewTransition || this.cameraView === enabled) return;
    this.cameraViewTransition = true;
    try {
      if (enabled) {
        // The webview iframe lacks fullscreen permission. The workbench owns
        // fullscreen and hiding its chrome, while the webview owns the prompt.
        this.panel.reveal(this.panel.viewColumn);
        await vscode.commands.executeCommand('workbench.action.exitZenMode');
        if (vscode.window.tabGroups.all.length > 1) {
          await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
          this.cameraViewMaximizedGroup = true;
        }
        await vscode.commands.executeCommand('workbench.action.toggleZenMode');
      } else {
        await vscode.commands.executeCommand('workbench.action.exitZenMode');
        if (this.cameraViewMaximizedGroup) {
          await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
          this.cameraViewMaximizedGroup = false;
        }
      }
      this.cameraView = enabled;
      this.post({ type: 'cameraView', enabled });
    } catch {
      void vscode.window.showWarningMessage('Read Aloud could not switch Camera View.');
    } finally {
      this.cameraViewTransition = false;
    }
  }

  // ---- message handling ----------------------------------------------------

  private async onMessage(m: any) {
    switch (m?.type) {
      case 'openReaderLink': {
        if (typeof m.destination !== 'string') break;
        const link = parseLink(m.destination);
        if (!link) break;
        try {
          if (link.kind === 'external') {
            await vscode.env.openExternal(vscode.Uri.parse(link.url));
            break;
          }
          if (this.docUri?.scheme !== 'file' || this.docUri.authority) break;
          const uri = vscode.Uri.file(resolve(dirname(this.docUri.fsPath), link.file));
          if (link.line) {
            const pos = new vscode.Position(link.line - 1, 0);
            await vscode.window.showTextDocument(uri, {selection: new vscode.Range(pos, pos)});
          } else if (/\.md$/i.test(link.file)) {
            await vscode.commands.executeCommand('vscode.openWith', uri, 'markdownReadAloudLocal.reviewEditor');
          } else {
            await vscode.commands.executeCommand('vscode.open', uri);
          }
        } catch { void vscode.window.showWarningMessage('Could not open the linked destination.'); }
        break;
      }
      case 'localImage': {
        const doc = this.docUri;
        if (!doc || doc.scheme !== 'file' || doc.authority || typeof m.src !== 'string') {
          this.post({type:'localImage', id:m.id});
          break;
        }
        const roots = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file' && !f.uri.authority);
        const data = await readLocalImage(m.src, dirname(doc.fsPath), roots.map(f => f.uri.fsPath));
        if (this.docUri === doc) this.post({type:'localImage', id:m.id, data});
        break;
      }
      case 'nativeSpeak': {
        if (process.platform !== 'darwin' || typeof m.text !== 'string') break;
        this.nativeSpeech?.kill();
        const helper = vscode.Uri.joinPath(this.extensionUri, 'dist', 'speech').fsPath;
        const child = spawn('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', helper], {stdio:'pipe'});
        this.nativeSpeech = child;
        const finish = (ok: boolean) => {
          if (this.nativeSpeech !== child) return;
          this.nativeSpeech = undefined;
          this.post({type:'nativeEvent', id:m.id, event:ok ? 'end' : 'error'});
        };
        child.on('error', () => finish(false));
        child.stdin.on('error', () => finish(false));
        child.on('close', code => finish(code === 0));
        createInterface({input:child.stdout}).on('line', line => {
          if (this.nativeSpeech === child && /^\d+$/.test(line))
            this.post({type:'nativeEvent', id:m.id, event:'word', index:Number(line)});
        });
        child.stdin.write(JSON.stringify({text:m.text, rate:Math.min(3.5, Math.max(0.5, Number(m.rate))), volume:Math.min(1, Math.max(0, Number(m.volume)))}) + '\n');
        break;
      }
      case 'nativePause': this.nativeSpeech?.stdin.write('p'); break;
      case 'nativeResume': this.nativeSpeech?.stdin.write('r'); break;
      case 'nativeStop': this.nativeSpeech?.kill(); this.nativeSpeech = undefined; break;
      case 'ready':
        // the first 'ready' is the initial page load (its 'load' message is buffered
        // by VS Code); later ones mean the webview iframe was reloaded — re-send.
        this.readyCount++;
        if (this.lastLoad) this.post(this.lastLoad);
        break;
      case 'toggleCameraView':
        if (this.manualMode && this.panel.active) await this.setCameraView(!this.cameraView);
        break;
      case 'exitCameraView':
        await this.setCameraView(false);
        break;
      case 'manualMode':
        this.manualMode = m.enabled === true;
        break;
      case 'setGender':
        this.changeGender(m.gender === 'male' ? 'male' : 'female');
        break;
      case 'setAutoLang':
        this.setAutoLang(!!m.value);
        break;
      case 'setLocale':
        this.changeLocale(String(m.locale || this.activeLocale));
        break;
      case 'setVoice':
        this.changeVoice(String(m.shortName || ''));
        break;
      case 'position':
        this.savePosition(m);
        break;
      case 'playState':
        if (m.playing) {
          if (PlayerPanel.speaking !== this) PlayerPanel.speaking?.control('stop');
          PlayerPanel.speaking = this;
        } else if (PlayerPanel.speaking === this) {
          PlayerPanel.speaking = undefined;
        }
        this.updateStatus(!!m.playing);
        break;
      case 'openSource':
      case 'editSource':
        await this.revealSource(Number(m.line) || 1);
        break;
      case 'noSystemVoice':
        void vscode.window.showWarningMessage('Local speech paused. Check the installed voices in macOS Accessibility settings.');
        break;
      case 'persistPrefs':
        if (m.prefs && typeof m.prefs === 'object') {
          void this.context.globalState.update(PREFS_KEY, m.prefs);
        }
        break;
      // The reader's "Read tables aloud" switch. Same setting as markdownReadAloudLocal.tables,
      // so the export and the next document follow it.
      case 'setTables': {
        if (m.value !== 'read' && m.value !== 'skip') break;
        if (this.lastLoad) this.lastLoad.settings.tables = m.value; // an iframe reload resends it
        await vscode.workspace.getConfiguration('markdownReadAloudLocal').update('tables', m.value, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'persistSpeed': {
        const n = Number(m.value);
        if (!Number.isFinite(n)) break;
        const v = Math.min(3.5, Math.max(0.5, n));
        await vscode.workspace.getConfiguration('markdownReadAloudLocal').update('speed', v, vscode.ConfigurationTarget.Global);
        break;
      }
      case 'persistVolume': {
        const n = Number(m.value);
        if (!Number.isFinite(n)) break;
        const v = Math.min(1, Math.max(0, n));
        await vscode.workspace.getConfiguration('markdownReadAloudLocal').update('volume', v, vscode.ConfigurationTarget.Global);
        break;
      }
    }
  }

  // ---- per-document resume -------------------------------------------------

  private positions(): Record<string, StoredPosition> {
    return this.context.workspaceState.get<Record<string, StoredPosition>>(POSITIONS_KEY, {});
  }

  private savePosition(m: any) {
    const key = typeof m.docKey === 'string' ? m.docKey : '';
    if (!key) return;
    const all = { ...this.positions() };
    all[key] = { idx: Number(m.idx) || 0, total: Number(m.total) || 0, text: String(m.text || '').slice(0, 80), ts: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > MAX_POSITIONS) {
      keys.sort((a, b) => all[a].ts - all[b].ts);
      for (const k of keys.slice(0, keys.length - MAX_POSITIONS)) delete all[k];
    }
    void this.context.workspaceState.update(POSITIONS_KEY, all);
  }

  // ---- status bar mini-player ----------------------------------------------

  private playing = false;

  private updateStatus(playing: boolean) {
    this.playing = playing;
    if (PlayerPanel.current !== this) return;
    if (!PlayerPanel.status) {
      PlayerPanel.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
      PlayerPanel.status.command = 'markdownReadAloudLocal.togglePlayPause';
      this.context.subscriptions.push(PlayerPanel.status);
    }
    const t = this.docTitle.length > 24 ? this.docTitle.slice(0, 23) + '…' : this.docTitle;
    PlayerPanel.status.text = `${playing ? '$(debug-pause)' : '$(play)'} ${t}`;
    PlayerPanel.status.tooltip = vscode.l10n.t('Read Aloud — click to play/pause');
    PlayerPanel.status.show();
    this.panel.title = playing ? `▶ ${this.docTitle}` : this.docTitle;
  }

  // ---- jump to source (Alt+Click) -------------------------------------------

  private async revealSource(line: number) {
    if (!this.docUri) return;
    try {
      const doc = await vscode.workspace.openTextDocument(this.docUri);
      const ln = Math.max(0, Math.min(doc.lineCount - 1, this.baseLine - 1 + line - 1));
      const editor = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preserveFocus: false });
      const range = doc.lineAt(ln).range;
      editor.selection = new vscode.Selection(range.start, range.start);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    } catch {
      /* document may be gone */
    }
  }

  // ---- synthesis -------------------------------------------------------------

  private overrides(): Record<string, string> {
    return vscode.workspace.getConfiguration('markdownReadAloudLocal').get<Record<string, string>>('voiceOverrides', {});
  }

  private invalidateAndRefresh() {
    this.post({ type: 'voiceUi', ...this.voiceUiPayload() });
  }

  private setAutoLang(on: boolean) {
    this.autoLang = on;
    if (on) {
      this.activeLocale = this.docLocale;
      this.currentVoice = pickVoice(this.activeLocale, this.gender, this.overrides());
    }
    void vscode.workspace
      .getConfiguration('markdownReadAloudLocal')
      .update('perParagraphLanguage', on, vscode.ConfigurationTarget.Global);
    this.invalidateAndRefresh();
  }

  private changeGender(gender: Gender) {
    this.gender = gender;
    if (!this.autoLang) this.currentVoice = pickVoice(this.activeLocale, gender, this.overrides());
    void vscode.workspace
      .getConfiguration('markdownReadAloudLocal')
      .update('preferredGender', gender, vscode.ConfigurationTarget.Global);
    this.invalidateAndRefresh();
  }

  private changeLocale(locale: string) {
    this.autoLang = false;
    this.activeLocale = locale;
    this.currentVoice = pickVoice(locale, this.gender, this.overrides());
    this.invalidateAndRefresh();
  }

  private changeVoice(shortName: string) {
    const v = getVoice(shortName);
    this.autoLang = false;
    if (v) {
      this.gender = v.gender.toLowerCase() === 'male' ? 'male' : 'female';
      this.activeLocale = v.locale;
    }
    this.currentVoice = shortName;
    this.invalidateAndRefresh();
  }

  /** Everything the webview needs to render the voice/language controls. */
  private voiceUiPayload() {
    const pair = curatedPair(this.activeLocale);
    return {
      autoLang: this.autoLang,
      locale: this.activeLocale,
      localeName: localeDisplay(this.activeLocale),
      locales: allCuratedLocales(),
      voicePair: {
        female: pair.female ? { shortName: pair.female, name: displayName(pair.female) } : undefined,
        male: pair.male ? { shortName: pair.male, name: displayName(pair.male) } : undefined,
      },
      allVoices: voicesForLocale(this.activeLocale).map((v) => ({
        shortName: v.shortName,
        name: displayName(v.shortName),
        gender: v.gender.toLowerCase(),
        multilingual: v.multilingual,
      })),
      currentVoice: this.currentVoice,
      currentVoiceName: displayName(this.currentVoice),
      gender: this.gender,
    };
  }

  private post(message: any) {
    if (this.disposed) return;
    void this.panel.webview.postMessage(message);
  }

  /** Localized UI strings injected into the webview (vscode.l10n is host-only).
   *  Calls must use the literal vscode.l10n.t() form so @vscode/l10n-dev can extract them. */
  private uiStrings(): Record<string, string> {
    return {
      title: vscode.l10n.t('Read Aloud'),
      play: vscode.l10n.t('Play'),
      pause: vscode.l10n.t('Pause'),
      stop: vscode.l10n.t('Stop'),
      prev: vscode.l10n.t('Previous sentence'),
      next: vscode.l10n.t('Next sentence'),
      speed: vscode.l10n.t('Speed'),
      volume: vscode.l10n.t('Volume'),
      mute: vscode.l10n.t('Mute'),
      unmute: vscode.l10n.t('Unmute'),
      female: vscode.l10n.t('Female'),
      male: vscode.l10n.t('Male'),
      voice: vscode.l10n.t('Voice'),
      language: vscode.l10n.t('Language'),
      autoLangLabel: vscode.l10n.t('Auto language (per paragraph)'),
      multilingual: vscode.l10n.t('multilingual'),
      readingFont: vscode.l10n.t('Reading font'),
      comfort: vscode.l10n.t('Comfort'),
      compact: vscode.l10n.t('Compact'),
      cozy: vscode.l10n.t('Cozy'),
      wide: vscode.l10n.t('Wide'),
      flat: vscode.l10n.t('Full'),
      theme: vscode.l10n.t('Theme'),
      themeAuto: vscode.l10n.t('Follow VS Code'),
      themeStudy: vscode.l10n.t('Study'),
      themeDaylight: vscode.l10n.t('Daylight'),
      themePaper: vscode.l10n.t('Paper'),
      ambient: vscode.l10n.t('Ambient focus'),
      badges: vscode.l10n.t('Show language badges'),
      readTables: vscode.l10n.t('Read tables aloud'),
      readSection: vscode.l10n.t('Read section'),
      settings: vscode.l10n.t('More settings'),
      reading: vscode.l10n.t('Reading'),
      playback: vscode.l10n.t('Playback'),
      minShort: vscode.l10n.t('~{0} min'),
      edit: vscode.l10n.t('Edit source'),
      download: vscode.l10n.t('Download as audio file'),
      collapseAll: vscode.l10n.t('Collapse all sections'),
      expandAll: vscode.l10n.t('Expand all sections'),
      toggleSection: vscode.l10n.t('Toggle section'),
      backToReading: vscode.l10n.t('Back to reading'),
      startOver: vscode.l10n.t('Start over'),
      resumed: vscode.l10n.t('Resumed where you left off'),
      sleepTimer: vscode.l10n.t('Sleep timer'),
      off: vscode.l10n.t('Off'),
      untilSectionEnd: vscode.l10n.t('Until end of section'),
      codeBlock: vscode.l10n.t('Code block'),
      heading: vscode.l10n.t('Heading'),
      sentenceOf: vscode.l10n.t('Sentence {0} of {1}'),
      progress: vscode.l10n.t('Progress'),
      nothingToRead: vscode.l10n.t('Nothing readable in this document.'),
      openInEditor: vscode.l10n.t('Alt+Click a sentence to open it in the editor'),
      fontSerifSub: vscode.l10n.t('warm serif'),
      fontSansSub: vscode.l10n.t('clean sans'),
      fontA11ySub: vscode.l10n.t('max legibility'),
      fontMonoSub: vscode.l10n.t('calm, technical'),
      support: vscode.l10n.t('Buy me a coffee on Ko-fi'),
      supportHint: vscode.l10n.t('Opens ko-fi.com/robinreiche in the browser'),
    };
  }

  private fontFaceCss(): string {
    const base = vscode.Uri.joinPath(this.extensionUri, 'media', 'fonts');
    return Object.entries(FONT_FILES)
      .map(([file, [family, weight, style]]) => {
        const uri = 'data:font/woff2;base64,' + readFileSync(vscode.Uri.joinPath(base, file).fsPath).toString('base64');
        return `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;src:url(${uri}) format('woff2');}`;
      })
      .join('\n');
  }

  private getHtml(webview: vscode.Webview): string {
    const n = nonce();
    const L = this.uiStrings();
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const l10nBlob = JSON.stringify(L).replace(/</g, '\\u003c');
    const uiLang = vscode.env.language || 'en';
    const js = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'reader.js'));
    const breaksJs = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'sentenceBreaks.js'));
    const css = readFileSync(vscode.Uri.joinPath(this.extensionUri, 'media', 'reader.css').fsPath, 'utf8');
    const markdown = vscode.extensions.getExtension('vscode.markdown-language-features');
    const colors = markdown ? readFileSync(vscode.Uri.joinPath(markdown.extensionUri,'media','highlight.css').fsPath,'utf8') : '';
    const mermaid = vscode.extensions.getExtension('vscode.mermaid-markdown-features');
    const config = vscode.workspace.getConfiguration('markdown-mermaid');
    const settings = Object.fromEntries(['darkModeTheme','lightModeTheme','maxTextSize','resizable','maxHeight'].map(key => [key,config.get(key)]));
    settings.clickDrag = config.get('mouseNavigation.enabled');
    settings.showControls = config.get('controls.show');
    const csp = [
      `default-src 'none'`,
      `media-src blob: data:`,
      `connect-src 'none'`,
      `form-action 'none'`,
      `base-uri 'none'`,
      `img-src data:`,
      `style-src 'unsafe-inline'`,
      `script-src 'nonce-${n}'`,
      `font-src data:`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="${esc(uiLang)}">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>${this.fontFaceCss()}</style>
<style>${css}</style>
<style>${colors}
:root { --reader-preview-font-size: ${Number(vscode.workspace.getConfiguration('markdown.preview').get('fontSize',14))}px;
        --reader-preview-line-height: ${Number(vscode.workspace.getConfiguration('markdown.preview').get('lineHeight',1.6))}; }
</style>
<title>${esc(L.title)}</title>
</head>
<body class="hide-badges">
  <div id="app"></div>
  <span id="markdown-mermaid" hidden data-config="${esc(JSON.stringify(settings))}"></span>
  <div id="sr" class="sr-only" role="status" aria-live="polite"></div>
  <script nonce="${n}">window.__l10n=${l10nBlob};window.__nativeMac=${process.platform === 'darwin'};window.__uiLocale=${JSON.stringify(uiLang)};</script>
  <script nonce="${n}" src="${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'highlight.js'))}"></script>
  ${mermaid ? `<script nonce="${n}" type="module" src="${webview.asWebviewUri(vscode.Uri.joinPath(mermaid.extensionUri,'markdown-preview-out','index.js'))}"></script>` : `<script nonce="${n}" src="${webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri,'dist','mermaid.min.js'))}"></script>`}
  <script nonce="${n}" src="${breaksJs}"></script>
  <script nonce="${n}" src="${js}"></script>
</body>
</html>`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.nativeSpeech?.kill();
    if (this.cameraView) void this.setCameraView(false);
    if (this.updateTimer) clearTimeout(this.updateTimer);
    if (PlayerPanel.current === this) {
      PlayerPanel.current = undefined;
      PlayerPanel.status?.hide();
    }
    if (PlayerPanel.commandPanel === this) PlayerPanel.commandPanel = undefined;
    if (PlayerPanel.speaking === this) PlayerPanel.speaking = undefined;
    this.panel.dispose();
    while (this.disposables.length) this.disposables.pop()?.dispose();
  }
}

/** Plain-text anchor for "read from cursor": the first prose-looking line at/after the offset. */
function anchorFrom(source: string, offset: number): string | undefined {
  const rest = source.slice(Math.max(0, Math.min(source.length, offset)));
  for (const raw of rest.split('\n').slice(0, 40)) {
    const plain = raw
      .replace(/`{3,}.*/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[#>*_`~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const words = plain.match(/[\p{L}\p{N}']+/gu) || [];
    if (words.length >= 3) return plain.slice(0, 80);
  }
  return undefined;
}
