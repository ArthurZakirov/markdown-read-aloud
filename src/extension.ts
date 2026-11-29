import * as vscode from 'vscode';
import { PlayerPanel } from './player/playerPanel';
import { titleFor } from './reader';

function localDocument(uri: vscode.Uri) {
  if (uri.scheme === 'untitled' || (uri.scheme === 'file' && !uri.authority)) return true;
  void vscode.window.showInformationMessage('The offline reader can open local files and untitled documents.');
  return false;
}

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(
    'markdownReadAloudLocal.reviewEditor',
    {
      async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel) {
        if (!localDocument(document.uri)) {
          panel.webview.html = '<p>The offline reader requires a local document.</p>';
          return;
        }
        PlayerPanel.openReviewEditor(context, document, panel);
        if (panel.active) await expandReviewGroup();
      },
    },
    { webviewOptions: { retainContextWhenHidden: true } },
  ));
  const reg = (id: string, fn: (...a: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('markdownReadAloudLocal.readDocument', (uriArg?: vscode.Uri) => readDocument(context, uriArg));
  reg('markdownReadAloudLocal.review', (uri?: vscode.Uri) => readDocument(context, uri, false, true));
  reg('markdownReadAloudLocal.record', () => readDocument(context, undefined, true));
  reg('markdownReadAloudLocal.readFromCursor', () => readFromCursor(context));
  reg('markdownReadAloudLocal.readSelection', () => readSelection(context));
  reg('markdownReadAloudLocal.stop', () => PlayerPanel.playbackTarget?.control('stop'));
  reg('markdownReadAloudLocal.togglePlayPause', () => {
    if (PlayerPanel.playbackTarget) PlayerPanel.playbackTarget.control('playpause');
    else vscode.window.showInformationMessage(vscode.l10n.t('Read Aloud: no active player. Run "Read Aloud: Read Document" to start.'));
  });
  reg('markdownReadAloudLocal.openPlayer', () => readDocument(context, undefined, false, true));
}


async function resolveDocument(uriArg?: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  if (uriArg) {
    if (!localDocument(uriArg)) return;
    try {
      return await vscode.workspace.openTextDocument(uriArg);
    } catch {
      /* fall through */
    }
  }
  const editor = vscode.window.activeTextEditor;
  if (editor) return localDocument(editor.document.uri) ? editor.document : undefined;
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (input instanceof vscode.TabInputCustom && /\.md$/i.test(input.uri.path)) {
    if (!localDocument(input.uri)) return;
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
    const viewType = 'markdownReadAloudLocal.reviewEditor';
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
  if (!localDocument(doc.uri)) return;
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
  if (!localDocument(editor.document.uri)) return;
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
