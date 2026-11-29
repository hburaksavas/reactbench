const vscode = require('vscode');
const { parse } = require('@babel/parser');
const { registerEditing } = require('./editing.cjs');
const path = require('node:path');
const { resolver } = require('./paths.cjs');
const { importEdit, importContext, importPlan } = require('./imports.cjs');
const { registerJsxTools } = require('./jsx-tools.cjs');

function importResolver(document, index) {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const root = folder?.uri.fsPath ?? path.dirname(document.uri.fsPath);
  const settings = vscode.workspace.getConfiguration('reactbench', document.uri);
  const aliases = settings.get('aliases', {});
  const preferred = settings.get('preferredEntrypoints', []);
  return resolver(document.uri.fsPath, root, aliases, index && (file => index.hasFile(file)),
    Array.isArray(preferred) ? preferred : []);
}

function importCandidates(document, index, query, limit) {
  const paths = importResolver(document, index);
  const preferred = vscode.workspace.getConfiguration('reactbench', document.uri).get('preferredEntrypoints', []);
  const candidates = index.search(query, Array.isArray(preferred) && preferred.length ? Infinity : limit)
    .map(entry => ({ ...entry, specifier: paths.specifier(entry.path) }));
  if (Array.isArray(preferred)) {
    const rank = id => preferred.includes(id) ? preferred.indexOf(id) : preferred.length;
    candidates.sort((a, b) => rank(a.specifier) - rank(b.specifier));
  }
  return candidates.slice(0, limit);
}

function componentProps(node, bindings = new Map()) {
  const seen = new Set();
  while (node?.type === 'Identifier' || node?.type === 'CallExpression') {
    if (seen.has(node)) break;
    seen.add(node);
    node = node.type === 'Identifier' ? bindings.get(node.name) : node.arguments[0];
  }
  const param = node?.params?.[0];
  const pattern = param?.type === 'AssignmentPattern' ? param.left : param;
  return pattern?.type === 'ObjectPattern' ? pattern.properties
    .filter(prop => prop.type === 'ObjectProperty' && !prop.computed)
    .map(prop => prop.key.name ?? prop.key.value).filter(name => typeof name === 'string') : [];
}

function componentEntry(name, node, bindings, isDefault = false) {
  return { name, local: node?.id?.name ?? node?.name ?? name, props: componentProps(node, bindings), isDefault };
}

function containsJsx(node) {
  if (!node?.type) return false;
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return true;
  return Object.values(node).some((value) => Array.isArray(value)
    ? value.some(containsJsx)
    : containsJsx(value));
}

function componentFunction(node, wrappers, namespaces, bindings, seen = new Set()) {
  if (['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration', 'ClassDeclaration', 'ClassExpression']
    .includes(node?.type)) {
    return containsJsx(node.body);
  }
  if (node?.type === 'Identifier' && !seen.has(node.name)) {
    seen.add(node.name);
    return componentFunction(bindings.get(node.name), wrappers, namespaces, bindings, seen);
  }
  if (node?.type !== 'CallExpression') return false;
  const { callee, arguments: [component] } = node;
  const isWrapper = (callee.type === 'Identifier' && wrappers.has(callee.name))
    || (callee.type === 'MemberExpression' && !callee.computed
      && namespaces.has(callee.object.name) && ['memo', 'forwardRef'].includes(callee.property.name));
  return isWrapper && componentFunction(component, wrappers, namespaces, bindings, seen);
}

function extract(source, file) {
  if (!source.includes('export')) return [];
  const { program } = parse(source, { sourceType: 'unambiguous', plugins: ['jsx'] });
  const wrappers = new Set();
  const namespaces = new Set();
  const bindings = new Map();
  for (const statement of program.body) {
    const declaration = statement.declaration ?? statement;
    if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
      if (declaration.id) bindings.set(declaration.id.name, declaration);
    } else if (declaration.type === 'VariableDeclaration') {
      for (const { id, init } of declaration.declarations) {
        if (id.type === 'Identifier') bindings.set(id.name, init);
      }
    }
  }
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
  const names = program.body.flatMap(({ type, declaration, source, specifiers }) => {
    if (type === 'ExportAllDeclaration' && source.value.startsWith('.')) return [{ star: true, from: source.value }];
    if (type !== 'ExportNamedDeclaration') return [];
    if (!declaration) {
      return specifiers.flatMap(({ local, exported }) => {
        const name = exported?.name;
        if (!name) return [];
        if (source) return local && source.value.startsWith('.')
          ? [{ name, from: source.value, imported: local.name, isDefault: name === 'default' }]
          : [{ name, other: true }];
        if (/^[A-Z]/.test(name) && componentFunction(local, wrappers, namespaces, bindings)) {
          return [componentEntry(name, local, bindings)];
        }
        return [{ name, other: true, local: local?.name }];
      });
    }
    if (declaration?.type === 'FunctionDeclaration' && /^[A-Z]/.test(declaration.id?.name ?? '')) {
      return [componentEntry(declaration.id.name, declaration, bindings)];
    }
    if (declaration?.type !== 'VariableDeclaration') return declaration?.id?.name
      ? [{ name: declaration.id.name, other: true }] : [];
    return declaration.declarations.flatMap(({ id, init }) => id.type !== 'Identifier' ? []
      : [/^[A-Z]/.test(id.name) && componentFunction(init, wrappers, namespaces, bindings)
        ? componentEntry(id.name, id, bindings) : { name: id.name, other: true }]);
  });
  const defaultExport = program.body.find(({ type }) => type === 'ExportDefaultDeclaration')?.declaration;
  if (componentFunction(defaultExport, wrappers, namespaces, bindings)) {
    const declaredName = defaultExport.id?.name ?? defaultExport.name;
    const basename = path.basename(file, path.extname(file));
    const filename = basename.toLowerCase() === 'index' ? path.basename(path.dirname(file)) : basename;
    const name = /^[A-Z]/.test(declaredName ?? '') ? declaredName
      : filename.replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, separator, char) => char.toUpperCase())
        .replace(/[^A-Za-z0-9]+$/, '');
    if (/^[A-Z]/.test(name)) names.push(componentEntry(name, defaultExport, bindings, true));
  }
  return names;
}

function jsxElementAt(node, start, end) {
  if (!node?.type || node.start > start || node.end < end) return undefined;
  if (node.type === 'JSXElement') {
    const { name } = node.openingElement;
    if (name.type === 'JSXIdentifier' && name.start === start && name.end >= end) return node;
  }
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      const element = jsxElementAt(child, start, end);
      if (element) return element;
    }
  }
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
      state.index = new DiskIndex((source, file) => {
        try { return extract(source, file); }
        catch (error) {
          if (error instanceof SyntaxError) return [];
          throw error;
        }
      });
      for (const root of state.roots) await state.index.scan(root, { signal });
      for (const document of vscode.workspace.textDocuments) {
        if (eligible(document, state) && document.isDirty) await state.index.overlay(document.uri.fsPath, document.getText(), { signal });
      }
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
    if (!state) return;
    state.ready = state.ready.then(async () => {
      if (!state.roots.some((root) => state.isSourcePath(root, fsPath))) return;
      await state.index.refresh(fsPath, { signal: state.controller.signal });
      for (const update of state.listeners) update();
    });
    watchFailure(state);
  };
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{js,jsx}');
  const eligible = (document, state) => document.uri.scheme === 'file' &&
    state.roots.some(root => state.isSourcePath(root, document.uri.fsPath));
  const overlay = (document, closed = false) => {
    if (!workspaceIndex || document.uri.scheme !== 'file' ||
      !['javascript', 'javascriptreact'].includes(document.languageId)) return;
    const state = workspaceIndex;
    const source = closed ? undefined : document.getText();
    state.ready = state.ready.then(async () => {
      if (!eligible(document, state) || state.controller.signal.aborted) return;
      await state.index.overlay(document.uri.fsPath, source, { signal: state.controller.signal });
      for (const update of state.listeners) update();
    });
    watchFailure(state);
  };
  async function readyIndex() {
    const state = getIndex();
    try { await state.ready; }
    catch (error) { if (error.name === 'AbortError') return; throw error; }
    if (state === workspaceIndex) return state.index;
  }
  registerJsxTools(context, { readyIndex, importResolver, importCandidates, componentProps });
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
    vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (contentChanges.length) overlay(document);
    }),
    vscode.workspace.onDidSaveTextDocument?.(document => overlay(document, true)) ?? { dispose() {} },
    vscode.workspace.onDidCloseTextDocument(document => overlay(document, true)),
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
      const query = picker.value.trim();
      const matches = !query || !state.index ? [] : targetEditor
        ? importCandidates(targetEditor.document, state.index, query, 50) : state.index.search(query);
      picker.items = matches.map(({ name, path, definition = path, isDefault, specifier }) => ({
        label: name,
        description: specifier ?? vscode.workspace.asRelativePath(path),
        path, definition,
        isDefault
      }));
    };
    const timer = state.scanning ? setInterval(update, 150) : undefined;
    picker.onDidChangeValue(update);
    state.listeners.add(update);
    const closePicker = () => picker.hide();
    state.controller.signal.addEventListener('abort', closePicker);
    picker.onDidHide(() => {
      state.controller.signal.removeEventListener('abort', closePicker);
      state.listeners.delete(update);
      clearInterval(timer);
      controller.abort();
      picker.dispose();
    });
    picker.onDidAccept(async () => {
      const item = picker.selectedItems[0];
      if (!item) return;
      picker.hide();
      try {
        await state.ready;
      } catch (error) {
        if (error.name !== 'AbortError') vscode.window.showErrorMessage(`ReactBench: ${error.message}`);
        return;
      }
      if (workspaceIndex !== state) return;
      const current = state.index.exportAt(item.path, item.isDefault ? 'default' : item.label);
      if (current?.name !== item.label || (current.definition ?? current.path) !== item.definition) return;
      if (!targetEditor) {
        await vscode.window.showTextDocument(vscode.Uri.file(item.definition));
        return;
      }
      if (targetEditor.document.isClosed || item.path === targetEditor.document.uri.fsPath ||
        item.definition === targetEditor.document.uri.fsPath) return;
      let change;
      try {
        const paths = importResolver(targetEditor.document, state.index);
        change = importEdit(targetEditor.document.getText(), item.label, paths.specifier(item.path),
          item.isDefault, item.path, paths.resolveModule);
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
      if (!controller.signal.aborted && error.name !== 'AbortError') vscode.window.showErrorMessage(`ReactBench: ${error.message}`);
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
          const matches = importCandidates(document, state.index, prefix, 15);
          const source = document.getText();
          const options = { sourceType: 'module', plugins: ['jsx'], tokens: true };
          let ast;
          try {
            ast = parse(source, options);
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            // A partially typed tag needs a temporary closing delimiter for Babel.
            try {
              ast = parse(source.slice(0, end) + ' />' + source.slice(end), options);
            } catch (fallbackError) {
              if (fallbackError instanceof SyntaxError) return [];
              throw fallbackError;
            }
          }
          const element = jsxElementAt(ast.program, start, end);
          if (!element) return [];
          const closingName = element.closingElement?.name;
          const paths = importResolver(document, state.index);
          const context = importContext(ast, start);
          for (const node of context.imports) {
            for (const binding of node.specifiers) {
              if (!binding.local.name.startsWith(prefix)) continue;
              const file = paths.resolveModule(node.source.value);
              if (!file) continue;
              const exported = binding.type === 'ImportDefaultSpecifier' ? 'default' : binding.imported?.name;
              const entry = state.index.exportAt(file, exported);
              if (entry && !matches.some(item => item.path === file && item.name === entry.name)) matches.push(entry);
            }
          }
          return matches.flatMap(({ name, path: target, definition, isDefault }, rank) => {
            if (target === document.uri.fsPath || definition === document.uri.fsPath) return [];
            const plan = importPlan(context, name, paths.specifier(target), isDefault, target, paths.resolveModule);
            if (!plan || plan.edit?.offset >= start) return [];
            const { local, edit } = plan;
            const item = new vscode.CompletionItem(local, vscode.CompletionItemKind.Class);
            item.sortText = String(rank).padStart(3, '0');
            item.filterText = local.startsWith(prefix) ? local : name;
            item.range = new vscode.Range(document.positionAt(start), document.positionAt(element.openingElement.name.end));
            item.detail = vscode.workspace.asRelativePath(target);
            item.additionalTextEdits = edit ? [vscode.TextEdit.insert(document.positionAt(edit.offset), edit.text)] : [];
            if (closingName) {
              const range = new vscode.Range(document.positionAt(closingName.start), document.positionAt(closingName.end));
              item.additionalTextEdits.push(vscode.TextEdit.replace(range, local));
            }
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
