const vscode = require('vscode');
const { parse } = require('@babel/parser');
const { registerEditing } = require('./editing.cjs');
const path = require('node:path');
const { moduleSpecifier, importEdit } = require('./imports.cjs');

function importPath(document, target) {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const root = folder?.uri.fsPath ?? path.dirname(document.uri.fsPath);
  const aliases = vscode.workspace.getConfiguration('reactbench', document.uri).get('aliases', {});
  return moduleSpecifier(document.uri.fsPath, target, root, aliases);
}

function containsJsx(node) {
  if (!node?.type) return false;
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return true;
  return Object.values(node).some((value) => Array.isArray(value)
    ? value.some(containsJsx)
    : containsJsx(value));
}

function componentFunction(node, wrappers, namespaces) {
  if (node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression') {
    return containsJsx(node.body);
  }
  if (node?.type !== 'CallExpression') return false;
  const { callee, arguments: [component] } = node;
  const isWrapper = (callee.type === 'Identifier' && wrappers.has(callee.name))
    || (callee.type === 'MemberExpression' && !callee.computed
      && namespaces.has(callee.object.name) && ['memo', 'forwardRef'].includes(callee.property.name));
  return isWrapper && componentFunction(component, wrappers, namespaces);
}

function extract(source) {
  const hasFunction = source.includes('function') || (source.includes('=>') && source.includes('<'));
  if (!source.includes('export') || !hasFunction) return [];
  const { program } = parse(source, { sourceType: 'unambiguous', plugins: ['jsx'] });
  const wrappers = new Set();
  const namespaces = new Set();
  for (const { type, source, specifiers } of program.body) {
    if (type !== 'ImportDeclaration' || source.value !== 'react') continue;
    for (const specifier of specifiers) {
      if (specifier.type === 'ImportDefaultSpecifier' || specifier.type === 'ImportNamespaceSpecifier') {
        namespaces.add(specifier.local.name);
      } else if (['memo', 'forwardRef'].includes(specifier.imported.name ?? specifier.imported.value)) {
        wrappers.add(specifier.local.name);
      }
    }
  }
  return program.body.flatMap(({ type, declaration }) => {
    if (type !== 'ExportNamedDeclaration') return [];
    if (declaration?.type === 'FunctionDeclaration' && /^[A-Z]/.test(declaration.id?.name ?? '')) {
      return [declaration.id.name];
    }
    if (declaration?.type !== 'VariableDeclaration') return [];
    return declaration.declarations
      .filter(({ id, init }) => /^[A-Z]/.test(id.name ?? '') && componentFunction(init, wrappers, namespaces))
      .map(({ id }) => id.name);
  });
}

exports.activate = (context) => {
  registerEditing(context);
  let workspaceIndex;
  const invalidate = () => {
    workspaceIndex?.controller.abort();
    workspaceIndex = undefined;
  };
  const roots = () => (vscode.workspace.workspaceFolders ?? [])
    .filter(({ uri }) => uri.scheme === 'file').map(({ uri }) => uri.fsPath);
  const getIndex = () => {
    if (workspaceIndex) return workspaceIndex;
    const state = { roots: roots(), controller: new AbortController(), scanning: true, listeners: new Set() };
    const { signal } = state.controller;
    state.ready = (async () => {
      const { DiskIndex, isSourcePath } = await import('./disk-index.mjs');
      state.isSourcePath = isSourcePath;
      state.index = new DiskIndex((source) => {
        try { return extract(source); }
        catch (error) {
          if (error instanceof SyntaxError) return [];
          throw error;
        }
      });
      for (const root of state.roots) await state.index.scan(root, { signal });
      state.scanning = false;
    })();
    workspaceIndex = state;
    watchFailure(state);
    return state;
  };
  function watchFailure(state) {
    // A failed scan or refresh can be retried by the next request.
    state.ready.catch(() => {
      if (workspaceIndex === state) invalidate();
    });
  }
  const refresh = ({ fsPath }) => {
    const state = workspaceIndex;
    if (!state?.isSourcePath || !state.roots.some((root) => state.isSourcePath(root, fsPath))) return;
    state.ready = state.ready.then(async () => {
      await state.index.refresh(fsPath, { signal: state.controller.signal });
      for (const update of state.listeners) update();
    });
    watchFailure(state);
  };
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{js,jsx}');
  const warmIndex = (document) => {
    if (document.uri.scheme === 'file'
      && (document.languageId === 'javascript' || document.languageId === 'javascriptreact')
      && vscode.workspace.getWorkspaceFolder(document.uri)) {
      getIndex();
    }
  };
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate(refresh),
    watcher.onDidChange(refresh),
    watcher.onDidDelete(refresh),
    vscode.workspace.onDidChangeWorkspaceFolders(invalidate),
    vscode.workspace.onDidOpenTextDocument(warmIndex),
    { dispose: invalidate }
  );
  async function findComponent(targetEditor) {
    if (!roots().length) return vscode.window.showInformationMessage('Open a local project folder.');
    const state = getIndex();
    const picker = vscode.window.createQuickPick();
    const controller = new AbortController();
    picker.placeholder = 'Component adının başını yaz';
    picker.busy = state.scanning;
    const update = () => {
      picker.items = picker.value.trim() && state.index ? state.index.search(picker.value.trim()).map(({ name, path }) => ({
        label: name,
        description: vscode.workspace.asRelativePath(path),
        path
      })) : [];
    };
    const timer = state.scanning ? setInterval(update, 150) : undefined;
    picker.onDidChangeValue(update);
    state.listeners.add(update);
    picker.onDidHide(() => {
      state.listeners.delete(update);
      clearInterval(timer);
      controller.abort();
      picker.dispose();
    });
    picker.onDidAccept(async () => {
      const item = picker.selectedItems[0];
      if (!item) return;
      picker.hide();
      if (!targetEditor) {
        await vscode.window.showTextDocument(vscode.Uri.file(item.path));
        return;
      }
      if (targetEditor.document.isClosed || item.path === targetEditor.document.uri.fsPath) return;
      let change;
      try {
        change = importEdit(targetEditor.document.getText(), item.label, importPath(targetEditor.document, item.path));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return vscode.window.showWarningMessage('Import eklemek için önce sözdizimi hatasını düzelt.');
      }
      if (change) {
        await targetEditor.edit((edit) => edit.insert(targetEditor.document.positionAt(change.offset), change.text));
      }
    });
    picker.show();
    try {
      await state.ready;
      if (!controller.signal.aborted) update();
    } catch (error) {
      if (!controller.signal.aborted) vscode.window.showErrorMessage(`ReactBench: ${error.message}`);
    } finally {
      clearInterval(timer);
      if (!controller.signal.aborted) picker.busy = false;
    }
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('reactbench.findComponent', () => findComponent()),
    vscode.languages.registerCompletionItemProvider(
      ['javascript', 'javascriptreact'].map((language) => ({ language, scheme: 'file' })),
      {
        async provideCompletionItems(document, position, token) {
          if (token.isCancellationRequested || !roots().length) return [];
          const prefix = /<([A-Z][\w$]*)$/.exec(document.lineAt(position.line).text.slice(0, position.character))?.[1];
          if (!prefix) return [];
          const version = document.version;
          const state = getIndex();
          try {
            await state.ready;
          } catch (error) {
            if (error.name === 'AbortError' || token.isCancellationRequested) return [];
            throw error;
          }
          if (state !== workspaceIndex || token.isCancellationRequested || document.version !== version) return [];
          const end = document.offsetAt(position);
          const start = end - prefix.length;
          const source = document.getText();
          const suffix = source.slice(end);
          // Supply a temporary closing delimiter only when the editor has not already added one.
          const parseable = /^\s*\/>/.test(suffix) ? source : source.slice(0, end) + ' />' + suffix;
          return state.index.search(prefix, 15).flatMap(({ name, path: target }) => {
            if (target === document.uri.fsPath) return [];
            let edit;
            try {
              edit = importEdit(parseable, name, importPath(document, target));
            } catch (error) {
              if (error instanceof SyntaxError) return [];
              throw error;
            }
            if (!edit || edit.offset >= start) return [];
            const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Class);
            item.range = new vscode.Range(document.positionAt(start), position);
            item.detail = vscode.workspace.asRelativePath(target);
            item.additionalTextEdits = [vscode.TextEdit.insert(document.positionAt(edit.offset), edit.text)];
            return [item];
          });
        }
      }
    ),
    vscode.commands.registerCommand('reactbench.insertComponentImport', () => {
      const editor = vscode.window.activeTextEditor;
      if (editor?.document.uri.scheme === 'file' && ['javascript', 'javascriptreact'].includes(editor.document.languageId)) {
        return findComponent(editor);
      }
      return vscode.window.showInformationMessage('Import eklemek için bir JavaScript dosyası aç.');
    })
  );
  for (const document of vscode.workspace.textDocuments) warmIndex(document);
};
