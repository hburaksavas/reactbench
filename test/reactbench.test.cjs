const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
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

test('component completion returns a JSX tag and an alias import edit', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'reactbench-completion-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'CreditForm.js'), 'export function CreditForm(){ return <div/>; }');
  await writeFile(path.join(root, 'credit-dialog.jsx'), 'export default () => <dialog />;');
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
      createFileSystemWatcher: () => ({ ...disposable, onDidCreate: subscribe, onDidChange: subscribe, onDidDelete: subscribe }),
      onDidChangeWorkspaceFolders: subscribe, onDidOpenTextDocument: subscribe,
      onDidChangeTextDocument: subscribe, onDidCloseTextDocument: subscribe,
      getWorkspaceFolder: () => ({ uri }), asRelativePath: path.basename,
      getConfiguration: () => ({ get: () => ({ '@ui': '.' }) })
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
          value: 'CreditDialog', show() {}, dispose() {}, onDidChangeValue: subscribe,
          hide() { this.onHide(); },
          onDidHide(fn) { this.onHide = fn; },
          onDidAccept(fn) { this.accept = fn; }
        };
        return picker;
      }
    },
    Uri: { file: (fsPath) => ({ fsPath }) },
    CompletionItem: class { constructor(label) { this.label = label; } },
    CompletionItemKind: { Class: 1 },
    Range: class {},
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
