const assert = require('node:assert/strict');
const { renameSync, writeFileSync, rmSync } = require('node:fs');
const vscode = require('vscode');

exports.run = async () => {
  const extension = vscode.extensions.getExtension('reactbench-local.reactbench-index-prototype');
  assert.ok(extension, 'ReactBench should be available in the Extension Host');
  await extension.activate();
  const commands = await vscode.commands.getCommands();
  assert.ok(commands.includes('reactbench.findComponent'));
  assert.ok(commands.includes('reactbench.insertComponentImport'));
  const root = vscode.workspace.workspaceFolders[0].uri;
  const uri = vscode.Uri.joinPath(root, 'src', 'CreditForm.js');
  const document = await vscode.workspace.openTextDocument(uri);
  const edits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', uri, {
    tabSize: 2, insertSpaces: true
  });
  const workspaceEdit = new vscode.WorkspaceEdit();
  workspaceEdit.set(uri, edits);
  assert.ok(await vscode.workspace.applyEdit(workspaceEdit));
  assert.equal(document.getText().replace(/\r\n/g, '\n'), 'export function CreditForm() {\n  return <div />\n}\n');
  const page = vscode.Uri.joinPath(root, 'Page.jsx');
  const pageDocument = await vscode.workspace.openTextDocument(page);
  const position = pageDocument.positionAt('export const page = <Credit'.length);
  const complete = async () => {
    const { items } = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', page, position);
    return items.filter((item) => item.detail?.startsWith('src'));
  };
  const [initial] = await complete();
  assert.equal(initial?.label, 'CreditForm', 'Completion should work before opening component search');
  assert.match(initial.additionalTextEdits[0].newText, /from "@ui\/CreditForm\.js"/);

  // The VS Code watcher can start delivering events after the first index scan.
  const probe = vscode.Uri.joinPath(root, 'WatcherReady.js');
  const watcher = vscode.workspace.createFileSystemWatcher('**/WatcherReady.js');
  let ready = false;
  const subscription = watcher.onDidCreate(() => { ready = true; });
  try {
    for (let attempt = 0; !ready && attempt < 30; attempt++) {
      writeFileSync(probe.fsPath, '');
      await new Promise((resolve) => setTimeout(resolve, 100));
      rmSync(probe.fsPath);
    }
    assert.ok(ready, 'VS Code file watcher should be ready before testing an external rename');
  } finally {
    subscription.dispose();
    watcher.dispose();
  }

  const renamed = vscode.Uri.joinPath(root, 'src', 'CreditPanel.js');
  renameSync(uri.fsPath, renamed.fsPath);
  writeFileSync(renamed.fsPath, 'function CreditPanel() { return <div />; }\nexport default CreditPanel;');
  const deadline = Date.now() + 5000;
  let items;
  while (Date.now() < deadline) {
    items = await complete();
    if (items.length === 1 && items[0].label === 'CreditPanel') {
      const [item] = items;
      const completionEdit = new vscode.WorkspaceEdit();
      completionEdit.set(page, [
        ...item.additionalTextEdits,
        vscode.TextEdit.replace(item.range, item.label)
      ]);
      assert.ok(await vscode.workspace.applyEdit(completionEdit));
      assert.equal(pageDocument.getText().replace(/\r\n/g, '\n'),
        'import CreditPanel from "@ui/CreditPanel.js";\nexport const page = <CreditPanel disabled>Content</CreditPanel>;');
      writeFileSync(process.env.REACTBENCH_TEST_RESULT, 'Activation, formatting, named and default imports, JSX props and rename refresh passed.');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(items.map((item) => item.label), ['CreditPanel'], 'Completion should replace the old component with the renamed one');
};
