import * as vscode from 'vscode';
import { PlayerPanel } from './player/playerPanel';
import { SupertonicHttpEngine } from './engines/supertonicHttpEngine';
import { titleFor } from './reader';
import { exportDocumentAudio } from './export/exportAudio';
import { showUpdateNote } from './updateNote';

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(
    'markdownReadAloud.reviewEditor',
    {
      async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel) {
        PlayerPanel.openReviewEditor(context, document, panel);
        if (panel.active) await expandReviewGroup();
      },
    },
    { webviewOptions: { retainContextWhenHidden: true } },
  ));
  const reg = (id: string, fn: (...a: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('markdownReadAloud.readDocument', (uriArg?: vscode.Uri) => readDocument(context, uriArg));
  reg('markdownReadAloud.review', (uri?: vscode.Uri) => readDocument(context, uri, false, true));
  reg('markdownReadAloud.record', () => readDocument(context, undefined, true));
  reg('markdownReadAloud.readFromCursor', () => readFromCursor(context));
  reg('markdownReadAloud.readSelection', () => readSelection(context));
  reg('markdownReadAloud.stop', () => PlayerPanel.playbackTarget?.control('stop'));
  reg('markdownReadAloud.togglePlayPause', () => {
    if (PlayerPanel.playbackTarget) PlayerPanel.playbackTarget.control('playpause');
    else vscode.window.showInformationMessage(vscode.l10n.t('Read Aloud: no active player. Run "Read Aloud: Read Document" to start.'));
  });
  reg('markdownReadAloud.openPlayer', () => readDocument(context, undefined, false, true));
  reg('markdownReadAloud.exportAudio', (uriArg?: vscode.Uri) => exportDocumentAudio(uriArg));
  reg('markdownReadAloud.checkSupertonic', () => checkSupertonic());
  void showUpdateNote(context);
}

/** Verify the local Supertonic server is reachable. Sends no document text. */
async function checkSupertonic() {
  const engine = new SupertonicHttpEngine();
  try {
    const info = await engine.health();
    vscode.window.showInformationMessage(
      vscode.l10n.t(
        'Read Aloud: local Supertonic server is running (version {0}, {1} voice styles loaded). No document text was sent.',
        String(info.version ?? 'unknown'),
        String(info.voices_loaded ?? 0)
      )
    );
  } catch (err: any) {
    vscode.window.showErrorMessage(
      vscode.l10n.t(
        'Read Aloud: no local Supertonic server at 127.0.0.1:7788 ({0}). Install it with "pip install supertonic[serve]" and start it with "supertonic serve --host 127.0.0.1 --port 7788".',
        String(err?.message || err)
      )
    );
  } finally {
    engine.dispose();
  }
}

async function resolveDocument(uriArg?: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  if (uriArg) {
    try {
      return await vscode.workspace.openTextDocument(uriArg);
    } catch {
      /* fall through */
    }
  }
  const editor = vscode.window.activeTextEditor;
  if (editor) return editor.document;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputCustom && /\.md$/i.test(input.uri.path)) {
    return vscode.workspace.openTextDocument(input.uri);
  }
  vscode.window.showErrorMessage(vscode.l10n.t('Read Aloud: open a Markdown file first.'));
  return undefined;
}

async function expandReviewGroup() {
  if (vscode.window.tabGroups.all.length > 1) {
    // Expand first to leave any previous maximized state before applying the toggle.
    await vscode.commands.executeCommand('workbench.action.minimizeOtherEditors');
    await vscode.commands.executeCommand('workbench.action.toggleMaximizeEditorGroup');
  }
}

async function readDocument(context: vscode.ExtensionContext, uriArg?: vscode.Uri, manual = false, review = false) {
  const doc = await resolveDocument(uriArg);
  if (!doc) return;
  if (!manual && /\.md$/i.test(doc.uri.path)) {
    const viewType = 'markdownReadAloud.reviewEditor';
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if ((input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) &&
        input.uri.toString() === doc.uri.toString()) {
      if (!(input instanceof vscode.TabInputCustom && input.viewType === viewType)) {
        await vscode.commands.executeCommand('reopenActiveEditorWith', viewType);
      }
    } else {
      await vscode.commands.executeCommand('vscode.openWith', doc.uri, viewType, vscode.ViewColumn.Active);
    }
    await expandReviewGroup();
    if (!review) PlayerPanel.current?.control('play');
    return;
  }
  const source = doc.getText();
  if (!source.trim()) {
    vscode.window.showInformationMessage(vscode.l10n.t('Read Aloud: nothing readable found in this document.'));
    return;
  }
  PlayerPanel.show(context, review).open(source, titleFor(doc.uri), { docUri: doc.uri, manual, review });
}

async function readFromCursor(context: vscode.ExtensionContext) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage(vscode.l10n.t('Read Aloud: open a Markdown file first.'));
    return;
  }
  const doc = editor.document;
  const source = doc.getText();
  if (!source.trim()) {
    vscode.window.showInformationMessage(vscode.l10n.t('Read Aloud: nothing readable found in this document.'));
    return;
  }
  PlayerPanel.show(context).open(source, titleFor(doc.uri), {
    docUri: doc.uri,
    startOffset: doc.offsetAt(editor.selection.active),
  });
}

async function readSelection(context: vscode.ExtensionContext) {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) {
    return readFromCursor(context);
  }
  const source = editor.document.getText(editor.selection);
  if (!source.trim()) {
    vscode.window.showInformationMessage(vscode.l10n.t('Read Aloud: nothing readable in the selection.'));
    return;
  }
  PlayerPanel.show(context).open(source, vscode.l10n.t('{0} (selection)', titleFor(editor.document.uri)), {
    docUri: editor.document.uri,
    isSelection: true,
    baseLine: editor.selection.start.line + 1,
  });
}

export function deactivate() {
  PlayerPanel.current?.dispose();
}
