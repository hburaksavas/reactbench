const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rename, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { importEdit, moduleSpecifier } = require('../imports.cjs');

test('import uses matching alias, preserves directives and avoids duplicates', () => {
  const root = process.cwd();
  const from = path.join(root, 'pages', 'Page.js');
  const to = path.join(root, 'src', 'CreditForm.js');
  assert.equal(moduleSpecifier(from, to, root, { '@ui': 'src' }), '@ui/CreditForm.js');
  assert.equal(moduleSpecifier(from, to, root, { '@ui': 'sr' }), '../src/CreditForm.js');
  assert.equal(moduleSpecifier(from, from, root), undefined);
  const source = '"use client";\nexport const page = <CreditForm />;';
  const { offset, text } = importEdit(source, 'CreditForm', '@ui/CreditForm.js');
  const updated = source.slice(0, offset) + text + source.slice(offset);
  assert.equal(updated, '"use client";\nimport { CreditForm } from "@ui/CreditForm.js";\nexport const page = <CreditForm />;');
  assert.equal(importEdit(updated, 'CreditForm', '@ui/CreditForm.js'), undefined);
});

test('command import preserves bindings, comments and existing module statements', () => {
  const target = path.resolve('admin/Button.jsx');
  const add = (source, isDefault = false) => {
    const edit = importEdit(source, 'Button', './admin/Button.jsx', isDefault, target,
      id => id === './admin/Button' ? target : undefined);
    if (!edit) return source;
    const result = source.slice(0, edit.offset) + edit.text + source.slice(edit.offset);
    require('@babel/parser').parse(result, { sourceType: 'module' });
    return result;
  };
  const collision = 'import Button from "./public"; const { AdminButton } = registry;';
  const updated = add(collision);
  assert.match(updated, /import \{ Button as AdminButton2 \} from ".\/admin\/Button.jsx"/);
  assert.equal(add(updated), updated);
  assert.equal(add('import { Card /* keep */, } from "./admin/Button";'),
    'import { Card, Button /* keep */, } from "./admin/Button";');
  assert.equal(add('import Card, {} from "./admin/Button";'),
    'import Card, { Button } from "./admin/Button";');
  assert.equal(add('import { Card } from "./admin/Button";', true),
    'import Button, { Card } from "./admin/Button";');
});

test('component completion returns a JSX tag and an alias import edit', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'reactbench-completion-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'CreditForm.js'), 'export function CreditForm(){ return <div/>; }');
  await writeFile(path.join(root, 'credit-dialog.jsx'), 'export default () => <dialog />;');
  await writeFile(path.join(root, 'index.js'), 'export { default as MainDialog } from "./credit-dialog";');
  await writeFile(path.join(root, 'jsconfig.json'), '{ "compilerOptions": { "paths": { "@dialogs": ["./index.js"] } } }');
  await writeFile(path.join(root, 'CreditViews.jsx'), [
    'import React, { memo as wrap } from "react";',
    'export const CreditHeading = () => <h1>Credit</h1>;',
    'export const CreditPanel = wrap(function Panel() { return <CreditHeading />; });',
    'export const CreditInput = React.forwardRef((props, ref) => <input {...props} ref={ref} />);',
    'export const CreditCount = () => 42;',
    'export const CreditLimit = 100;'
  ].join('\n'));
  const disposable = { dispose() {} };
  const subscribe = () => disposable;
  const uri = { scheme: 'file', fsPath: root };
  const commands = new Map();
  let completion;
  let picker;
  let openedFile;
  let editorImport;
  let query = 'CreditDialog';
  let aliases = { '@ui': '.' };
  let refresh, changeRoots;
  const editor = {
    document: {
      uri: { scheme: 'file', fsPath: path.join(root, 'Consumer.jsx') },
      languageId: 'javascriptreact',
      getText: () => '"use client";\nexport const page = <CreditDialog />;',
      positionAt: (offset) => offset
    },
    async edit(apply) { apply({ insert: (offset, text) => { editorImport = { offset, text }; } }); }
  };
  const original = Module._load;
  const api = {
    workspace: {
      workspaceFolders: [{ uri }], textDocuments: [],
      createFileSystemWatcher: () => ({ ...disposable, onDidCreate: subscribe, onDidChange: subscribe,
        onDidDelete(fn) { refresh = fn; return disposable; } }),
      onDidChangeWorkspaceFolders(fn) { changeRoots = fn; return disposable; }, onDidOpenTextDocument: subscribe,
      onDidChangeTextDocument: subscribe, onDidCloseTextDocument: subscribe,
      getWorkspaceFolder: () => ({ uri }), asRelativePath: path.basename,
      getConfiguration: () => ({ get: () => aliases })
    },
    languages: {
      createDiagnosticCollection: () => disposable, registerDocumentFormattingEditProvider: subscribe,
      registerCompletionItemProvider(_, provider) { completion = provider; return disposable; }
    },
    commands: { registerCommand(id, handler) { commands.set(id, handler); return disposable; } },
    window: {
      activeTextEditor: editor,
      async showTextDocument(uri) { openedFile = uri.fsPath; },
      createQuickPick() {
        picker = {
          value: query, show() {}, dispose() {}, onDidChangeValue: subscribe,
          hide() { this.hidden = true; this.onHide(); },
          onDidHide(fn) { this.onHide = fn; },
          onDidAccept(fn) { this.accept = fn; }
        };
        return picker;
      }
    },
    Uri: { file: (fsPath) => ({ fsPath }) },
    CompletionItem: class { constructor(label) { this.label = label; } },
    CompletionItemKind: { Class: 1 },
    Range: class { constructor(start, end) { this.start = start; this.end = end; } },
    TextEdit: {
      insert: (position, newText) => ({ position, newText }),
      replace: (range, newText) => ({ range, newText })
    }
  };
  try {
    Module._load = function(id, ...args) { return id === 'vscode' ? api : original.call(this, id, ...args); };
    require('../extension.cjs').activate({ subscriptions: [] });
  } finally {
    Module._load = original;
  }
  await commands.get('reactbench.findComponent')();
  picker.selectedItems = picker.items;
  await picker.accept();
  assert.equal(openedFile, path.join(root, 'credit-dialog.jsx'));
  await commands.get('reactbench.insertComponentImport')();
  picker.selectedItems = picker.items;
  await picker.accept();
  assert.deepEqual(editorImport, {
    offset: '"use client";'.length,
    text: '\nimport CreditDialog from "@ui/credit-dialog.jsx";'
  });
  let source = 'export const page = <Credit';
  const document = {
    uri: { scheme: 'file', fsPath: path.join(root, 'Page.js') },
    getText: () => source,
    lineAt: () => ({ text: source }),
    offsetAt: (position) => position.character,
    positionAt: (offset) => offset
  };
  const items = await completion.provideCompletionItems(document, { line: 0, character: source.length }, {});
  assert.deepEqual(items.map((item) => item.label).sort(), [
    'CreditDialog', 'CreditForm', 'CreditHeading', 'CreditInput', 'CreditPanel'
  ]);
  assert.equal(items.find((item) => item.label === 'CreditDialog').additionalTextEdits[0].newText,
    'import CreditDialog from "@ui/credit-dialog.jsx";\n');
  assert.match(items.find((item) => item.label === 'CreditForm').additionalTextEdits[0].newText, /from "@ui\/CreditForm\.js"/);
  assert.match(items.find((item) => item.label === 'CreditPanel').additionalTextEdits[0].newText, /from "@ui\/CreditViews\.jsx"/);
  const position = { line: 0, character: source.length };
  source += ' disabled />;';
  const closed = await completion.provideCompletionItems(document, position, {});
  assert.deepEqual(closed.map((item) => item.label).sort(), items.map((item) => item.label).sort());
  assert.match(closed.find((item) => item.label === 'CreditPanel').additionalTextEdits[0].newText, /from "@ui\/CreditViews\.jsx"/);
  source = 'export const page = <Credit disabled>Content</Credit>;';
  const paired = await completion.provideCompletionItems(document, position, {});
  assert.equal(paired.find((item) => item.label === 'CreditDialog').additionalTextEdits[1].newText, 'CreditDialog');
  aliases = {};
  query = 'MainDialog';
  await commands.get('reactbench.findComponent')();
  picker.selectedItems = picker.items;
  await picker.accept();
  assert.equal(openedFile, path.join(root, 'credit-dialog.jsx'));
  await commands.get('reactbench.insertComponentImport')();
  picker.selectedItems = picker.items;
  await picker.accept();
  assert.equal(editorImport.text, '\nimport { MainDialog } from "@dialogs";');

  await t.test('command and JSX completion agree with and without aliases', async (t) => {
    const initial = '"use client";\nexport const page = <Credit disabled>OK</Credit>;';
    let commandText;
    t.mock.method(editor.document, 'getText', () => commandText);
    t.mock.method(editor, 'edit', async apply => apply({ insert(offset, text) {
      commandText = commandText.slice(0, offset) + text + commandText.slice(offset);
    } }));
    async function acceptImport() {
      await commands.get('reactbench.insertComponentImport')();
      picker.selectedItems = picker.items;
      await picker.accept();
    }
    query = 'CreditDialog';
    for (const alias of [true, false]) {
      aliases = alias ? { '@ui': '.' } : {};
      commandText = initial;
      await acceptImport();
      await acceptImport();
      const specifier = alias ? '@ui/credit-dialog.jsx' : './credit-dialog.jsx';
      assert.equal(commandText, initial.replace('\n', '\nimport CreditDialog from "' + specifier + '";\n'));
      source = initial;
      const lines = source.split('\n');
      const pageCopy = { ...document, lineAt: line => ({ text: lines[line] }),
        offsetAt: position => lines[0].length + 1 + position.character };
      const cursor = lines[1].indexOf('<Credit') + '<Credit'.length;
      const list = await completion.provideCompletionItems(pageCopy, { line: 1, character: cursor }, {});
      const item = list.find(item => item.label === query);
      const edits = [...item.additionalTextEdits, { range: item.range, newText: item.label }]
        .map(edit => ({ start: edit.range?.start ?? edit.position, end: edit.range?.end ?? edit.position, text: edit.newText }))
        .sort((a, b) => b.start - a.start);
      for (const edit of edits) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
      assert.equal(source, commandText.replace('<Credit ', '<CreditDialog ').replace('</Credit>', '</CreditDialog>'));
    }
  });

  await t.test('pending completion discards edits for a previous document version', async () => {
    document.version = 1;
    source = 'export const page = <Credit';
    const position = { line: 0, character: source.length };
    const pending = completion.provideCompletionItems(document, position, {});
    source += 'Dialog';
    document.version++;
    assert.deepEqual(await pending, []);
    const current = await completion.provideCompletionItems(document, { line: 0, character: source.length }, {});
    assert.ok(current.some(item => item.label === 'CreditDialog'));
  });

  const extra = await mkdtemp(path.join(tmpdir(), 'reactbench-second-root-'));
  t.after(() => rm(extra, { recursive: true, force: true }));
  const previous = path.join(root, 'CreditForm.js');
  const renamed = path.join(root, 'Renamed.jsx');
  const duplicate = path.join(extra, 'Duplicate.jsx');
  await writeFile(duplicate, 'export function LedgerPanel() { return <div />; }');
  api.workspace.workspaceFolders.push({ uri: { scheme: 'file', fsPath: extra } });
  changeRoots();
  const { DiskIndex } = await import('../disk-index.mjs');
  const scan = DiskIndex.prototype.scan;
  // Deliver the rename after the first root was read, while the second scan is pending.
  t.mock.method(DiskIndex.prototype, 'scan', async function(folder, options) {
    if (folder === extra) {
      await rename(previous, renamed);
      await writeFile(renamed, 'export function LedgerPanel() { return <section />; }');
      refresh({ fsPath: previous });
      refresh({ fsPath: renamed });
    }
    await scan.call(this, folder, options);
  });
  query = 'Ledger';
  const find = () => commands.get('reactbench.findComponent')();
  async function suggestionsFor(prefix) {
    source = 'export const page = <' + prefix;
    return completion.provideCompletionItems(document, { line: 0, character: source.length }, {});
  }
  await find();
  assert.deepEqual((await suggestionsFor('Ledger')).map(item => item.detail).sort(), ['Duplicate.jsx', 'Renamed.jsx']);
  assert.deepEqual(picker.items.map(item => item.path).sort(), [duplicate, renamed].sort());
  assert.deepEqual(await suggestionsFor('CreditForm'), []);
  const livePicker = picker;
  await commands.get('reactbench.insertComponentImport')();
  picker.selectedItems = picker.items.filter(item => item.path === duplicate);
  editorImport = undefined;
  await rm(duplicate);
  refresh({ fsPath: duplicate });
  await picker.accept();
  assert.equal(editorImport, undefined, 'A queued deletion must invalidate the selected import');
  const [remaining] = await suggestionsFor('Ledger');
  assert.deepEqual(livePicker.items.map(item => item.path), [renamed]);
  livePicker.selectedItems = livePicker.items;
  await livePicker.accept();
  assert.equal(openedFile, renamed);
  await commands.get('reactbench.insertComponentImport')();
  picker.selectedItems = picker.items;
  await picker.accept();
  assert.equal(editorImport.text.trim(), remaining.additionalTextEdits[0].newText.trim());
  assert.match(editorImport.text, /from "\.\/Renamed\.jsx"/);
  await find();
  api.workspace.workspaceFolders.pop();
  changeRoots();
  assert.ok(picker.hidden, 'An open picker must release results from the previous workspace');
  await find();
  assert.deepEqual(picker.items.map(item => item.path), [renamed]);
  picker.hide();
});

test('disk index finds named JSX exports and removes renamed entries', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'reactbench-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { DiskIndex } = await import('../disk-index.mjs');
  const { parse } = require('@babel/parser');
  const index = new DiskIndex((source) => parse(source, { sourceType: 'module', plugins: ['jsx'] })
    .program.body.map((node) => node.declaration?.id?.name).filter(Boolean));
  const file = path.join(root, 'Credit.js');
  await writeFile(file, 'export function CreditForm() { return <div />; }');
  await index.scan(root);
  assert.deepEqual(index.search('Credit'), [{ name: 'CreditForm', path: file }]);
  await writeFile(file, 'export function CreditPanel() { return <section />; }');
  await index.refresh(file);
  assert.deepEqual(index.find('CreditForm'), []);
  assert.deepEqual(index.find('CreditPanel'), [file]);
});

test('barrel entries track the definition through changes, deletion and cycles', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'reactbench-barrel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { DiskIndex } = await import('../disk-index.mjs');
  const index = new DiskIndex(JSON.parse);
  const leaf = path.join(root, 'Button.jsx');
  const barrel = path.join(root, 'index.js');
  const save = async (file, entries) => {
    await writeFile(file, JSON.stringify(entries));
    await index.refresh(file);
  };
  await save(barrel, [{ name: 'Primary', from: './Button', imported: 'default' }]);
  assert.deepEqual(index.search('Primary'), []);
  await save(leaf, ['Button', { name: 'Button', isDefault: true }]);
  assert.deepEqual(index.search('Primary'), [{ name: 'Primary', path: barrel, definition: leaf }]);
  await save(leaf, [{ name: 'Button', from: './index', imported: 'Primary' }]);
  await save(barrel, [{ name: 'Primary', from: './Button', imported: 'Button' }]);
  assert.deepEqual(index.search('Primary'), []);
  await save(leaf, ['Button']);
  assert.deepEqual(index.find('Primary'), [barrel]);
  await rm(leaf);
  await index.refresh(leaf);
  assert.deepEqual(index.search('Primary'), []);
});

test('star exports handle cycles, shared origins, ambiguity and explicit overrides', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'reactbench-star-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { DiskIndex } = await import('../disk-index.mjs');
  const index = new DiskIndex(JSON.parse);
  const file = name => path.join(root, name + '.js');
  const star = from => ({ star: true, from: './' + from });
  const save = async (name, entries) => {
    await writeFile(file(name), JSON.stringify(entries));
    await index.refresh(file(name));
  };
  await save('a', ['Card', { name: 'PrivateCard', isDefault: true }]);
  await save('b', [star('a'), star('index')]);
  await save('index', [star('a'), star('b')]);
  assert.equal(index.exportAt(file('index'), 'Card').definition, file('a'));
  assert.equal(index.exportAt(file('index'), 'default'), undefined);
  assert.ok(index.search('Card').some(entry => entry.path === file('index')));
  await save('c', ['Card']);
  await save('index', [star('a'), star('b'), star('c')]);
  assert.equal(index.exportAt(file('index'), 'Card'), undefined);
  await save('index', [star('a'), star('c'), { name: 'Card', from: './a', imported: 'Card' }]);
  assert.equal(index.exportAt(file('index'), 'Card').definition, file('a'));
});
