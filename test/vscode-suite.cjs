const assert = require('node:assert/strict');
const { renameSync, writeFileSync, rmSync } = require('node:fs');
const vscode = require('vscode');

async function checkJsxTools(root) {
  const open = name => vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, name));
  const at = (doc, value) => doc.positionAt(doc.getText().indexOf(value) + value.length);
  const usage = await open('Usage.jsx');
  const { items } = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', usage.uri,
    at(usage, ' to'));
  assert.ok(items.some(item => item.label === 'tone' && item.kind === vscode.CompletionItemKind.Property));
  const profile = await open('src/Profile.jsx');
  const references = await vscode.commands.executeCommand('vscode.executeReferenceProvider', profile.uri, at(profile, 'function Pro'));
  assert.ok(references.some(item => item.uri.path.endsWith('/Usage.jsx') && item.range.start.line === 1));
  assert.ok(!references.some(item => item.uri.path.endsWith('/OtherUsage.jsx')));
  const quick = await open('Quick.jsx');
  const cursor = at(quick, '<Pro');
  const fixes = async () => (await vscode.commands.executeCommand('vscode.executeCodeActionProvider',
    quick.uri, new vscode.Range(cursor, cursor), vscode.CodeActionKind.QuickFix.value))
    .filter(action => action.title.startsWith('ReactBench import '));
  const actions = await fixes();
  assert.ok(actions[0]?.title.endsWith('(@ui)'));
  assert.ok(actions.some(action => action.title.includes('Other.jsx')));
  const update = new vscode.WorkspaceEdit();
  const profileName = profile.getText().indexOf('Profile');
  update.replace(profile.uri, new vscode.Range(profile.positionAt(profileName), profile.positionAt(profileName + 7)), 'ProfileDraft');
  assert.ok(await vscode.workspace.applyEdit(update));
  assert.ok(!(await fixes()).some(action => action.title.endsWith('(@ui)')));
  await vscode.window.showTextDocument(profile);
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
  assert.ok((await fixes())[0]?.title.endsWith('(@ui)'));
  assert.ok(await vscode.workspace.applyEdit(actions[0].edit));
  assert.match(quick.getText(), /^import \{ Profile \} from "@ui";/);
  const selected = await open('Extract.jsx');
  const editor = await vscode.window.showTextDocument(selected);
  editor.selection = new vscode.Selection(at(selected, 'return '), at(selected, '</section>'));
  await vscode.commands.executeCommand('reactbench.extractComponent', 'UserCard');
  assert.match(selected.getText(), /return <UserCard user=\{user\} \/>;/);
  assert.match(selected.getText(), /import \{ UserCard \} from ".\/UserCard.jsx";/);
  const created = await open('UserCard.jsx');
  assert.match(created.getText(), /export function UserCard\(\{ user \}\)/);
  assert.match(created.getText(), /<section>\{user.name\}<\/section>/);
}

async function checkBarrelCompletion(root) {
  const uri = vscode.Uri.joinPath(root, 'Dashboard.jsx');
  const document = await vscode.workspace.openTextDocument(uri);
  async function suggestions(prefix) {
    const position = document.positionAt(document.getText().indexOf('<') + 1 + prefix.length);
    return (await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', uri, position)).items;
  }
  const item = (await suggestions('But')).find(item => item.label === 'AdminButton' && item.detail?.endsWith('index.js'));
  assert.ok(item, 'Offer a collision-free local name for the named barrel export');
  const edit = new vscode.WorkspaceEdit();
  edit.set(uri, [vscode.TextEdit.replace(item.range, item.label), ...item.additionalTextEdits]);
  assert.ok(await vscode.workspace.applyEdit(edit));
  assert.equal(document.getText().replace(/\r\n/g, '\n'), [
    'import { Card, Button as AdminButton } from "@admin";',
    'const Button = 1;',
    'export const dashboard = <AdminButton disabled>OK</AdminButton>;'
  ].join('\n'));
  const existing = (await suggestions('Adm')).find(item => item.label === 'AdminButton' && item.detail?.endsWith('index.js'));
  assert.ok(existing, 'Offer the existing alias when typing its local name');
  assert.ok(existing.additionalTextEdits.every(edit => !edit.newText.includes('import')));
  const direct = (await suggestions('Adm')).find(item => item.label === 'AdminControl' && item.detail?.endsWith('Views.jsx'));
  assert.ok(direct?.additionalTextEdits.some(edit => edit.newText.includes('from "@views/Views.jsx"')),
    'Discover separately exported bindings and generate the jsconfig wildcard alias');
}

async function checkWorkspaceChanges(root) {
  const page = vscode.Uri.joinPath(root, 'SharedPage.jsx');
  const document = await vscode.workspace.openTextDocument(page);
  const position = document.positionAt('export const page = <Shared'.length);
  const directories = ['src', 'admin'];
  const extra = vscode.workspace.workspaceFolders[1];
  const file = 'SharedControl.jsx';
  const paths = directories.map(dir => vscode.Uri.joinPath(root, dir, file));
  paths.push(vscode.Uri.joinPath(extra.uri, file));
  async function expectSources(expected) {
    const wanted = expected.map(uri => vscode.workspace.asRelativePath(uri)).sort();
    let actual;
    const deadline = Date.now() + 8000;
    do {
      const { items } = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', page, position);
      const matches = items.filter(item => item.label === 'SharedControl' &&
        item.additionalTextEdits?.some(edit => edit.newText.includes('import { SharedControl }')));
      actual = matches.map(item => item.detail).sort();
      if (JSON.stringify(actual) === JSON.stringify(wanted)) return matches;
      await new Promise(resolve => setTimeout(resolve, 80));
    } while (Date.now() < deadline);
    assert.deepEqual(actual, wanted);
  }
  await expectSources(paths);
  rmSync(paths[1].fsPath);
  await expectSources([paths[0], paths[2]]);
  const changed = new Promise(resolve => {
    const sub = vscode.workspace.onDidChangeWorkspaceFolders(() => { sub.dispose(); resolve(); });
  });
  assert.ok(vscode.workspace.updateWorkspaceFolders(extra.index, 1));
  await changed;
  const [remaining] = await expectSources([paths[0]]);
  assert.match(remaining.additionalTextEdits[0].newText, /from "@ui\/SharedControl\.jsx"/);
}

exports.run = async () => {
  const extension = vscode.extensions.getExtension('reactbench-local.reactbench-index-prototype');
  assert.ok(extension, 'ReactBench should be available in the Extension Host');
  await extension.activate();
  const commands = await vscode.commands.getCommands();
  assert.ok(commands.includes('reactbench.findComponent'));
  assert.ok(commands.includes('reactbench.insertComponentImport'));
  const root = vscode.workspace.workspaceFolders[0].uri;
  await checkBarrelCompletion(root);
  await checkJsxTools(root);
  const uri = vscode.Uri.joinPath(root, 'src', 'CreditForm.js');
  const document = await vscode.workspace.openTextDocument(uri);
  const edits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', uri, {
    tabSize: 2, insertSpaces: true
  });
  const workspaceEdit = new vscode.WorkspaceEdit();
  workspaceEdit.set(uri, edits);
  assert.ok(await vscode.workspace.applyEdit(workspaceEdit));
  assert.equal(document.getText().replace(/\r\n/g, '\n'), 'export function CreditForm() {\n  return <div />\n}\n');
  assert.ok(await document.save());
  const page = vscode.Uri.joinPath(root, 'Page.jsx');
  const pageDocument = await vscode.workspace.openTextDocument(page);
  const position = pageDocument.positionAt('export const page = <Credit'.length);
  const complete = async () => {
    const { items } = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', page, position);
    return items.filter((item) => item.detail?.includes('src') && item.additionalTextEdits?.length);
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
      await checkWorkspaceChanges(root);
      writeFileSync(process.env.REACTBENCH_TEST_RESULT, 'JSX tools, completion, formatting, imports, rename, duplicate deletion and workspace removal passed.');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.deepEqual(items.map((item) => item.label), ['CreditPanel'], 'Completion should replace the old component with the renamed one');
};
