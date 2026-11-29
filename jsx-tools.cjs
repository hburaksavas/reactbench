const vscode = require('vscode');
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { importContext, importPlan } = require('./imports.cjs');

const selector = ['javascript', 'javascriptreact'].map(language => ({ language, scheme: 'file' }));
const options = { sourceType: 'unambiguous', plugins: ['jsx'], tokens: true };
const inside = (node, offset) => node.start <= offset && offset < node.end;
const range = (document, node) => new vscode.Range(document.positionAt(node.start), document.positionAt(node.end));

function syntax(source) {
  try { return parse(source, options); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
}

function bindingOrigin(binding, name, file, index, paths) {
  const declaration = binding?.path;
  if (!declaration) return;
  if (declaration.parentPath?.isImportDeclaration()) {
    const imported = declaration.isImportDefaultSpecifier() ? 'default'
      : declaration.isImportNamespaceSpecifier() ? name
      : declaration.node.imported.name ?? declaration.node.imported.value;
    const target = paths.resolveModule(declaration.parent.source.value);
    const origin = target && index.originAt(target, imported);
    if (origin && !origin.entry.other) return origin;
  }
  if (!name && binding.scope.path.isProgram()) return index.localOrigin(file, binding.identifier.name);
}

function tagOrigin(tag, index, file, paths) {
  const name = tag.node.name;
  if (name.type === 'JSXIdentifier') return bindingOrigin(tag.scope.getBinding(name.name), undefined, file, index, paths);
  if (name.type === 'JSXMemberExpression' && name.object.type === 'JSXIdentifier') {
    const binding = tag.scope.getBinding(name.object.name);
    if (binding?.path.isImportNamespaceSpecifier()) return bindingOrigin(binding, name.property.name, file, index, paths);
  }
}

function componentAt(ast, offset, file, index, paths) {
  let found;
  traverse(ast, {
    JSXOpeningElement(tag) {
      if (inside(tag.node.name, offset)) found = tagOrigin(tag, index, file, paths);
    },
    Identifier(identifier) {
      if (!inside(identifier.node, offset) || found) return;
      const binding = identifier.scope.getBinding(identifier.node.name);
      if (binding?.identifier === identifier.node || identifier.isReferencedIdentifier()) {
        found = bindingOrigin(binding, undefined, file, index, paths);
      }
    },
    ExportDefaultDeclaration(node) {
      const declaration = node.node.declaration;
      if (inside(declaration, offset) && !found) found = index.originAt(file, 'default');
    }
  });
  return found;
}

function extractSelection(document, selection) {
  const source = document.getText();
  const selected = document.getText(selection);
  const trimmed = selected.trim();
  const start = document.offsetAt(selection.start) + selected.indexOf(trimmed);
  const end = start + trimmed.length;
  const ast = syntax(source);
  if (!ast || !trimmed) return;
  let result;
  function inspect(element) {
    if (element.node.start !== start || element.node.end !== end) return;
    const props = new Set();
    let unsupported = false;
    const capture = (node, name) => {
      const binding = node.scope.getBinding(name);
      if (binding && !inside(element.node, binding.identifier.start)) props.add(name);
    };
    element.traverse({
      ReferencedIdentifier(node) {
        if (node.node.type !== 'Identifier') return;
        if (node.node.name === 'arguments' && !node.scope.getBinding('arguments')) unsupported = true;
        capture(node, node.node.name);
      },
      JSXOpeningElement(node) {
        let name = node.node.name;
        const member = name.type === 'JSXMemberExpression';
        while (name.type === 'JSXMemberExpression') name = name.object;
        if (name.type === 'JSXIdentifier' && (member || /^[A-Z_$]/.test(name.name))) capture(node, name.name);
      },
      ThisExpression() { unsupported = true; },
      Super() { unsupported = true; },
      MetaProperty() { unsupported = true; },
      PrivateName() { unsupported = true; },
      AwaitExpression() { unsupported = true; },
      YieldExpression() { unsupported = true; },
      AssignmentExpression() { unsupported = true; },
      UpdateExpression() { unsupported = true; }
    });
    const react = element.scope.getBinding('React');
    const classic = react?.path.parentPath?.isImportDeclaration() && react.path.parent.source.value === 'react' &&
      (react.path.isImportDefaultSpecifier() || react.path.isImportNamespaceSpecifier());
    if (classic) props.delete('React');
    if (!unsupported) result = {
      source: trimmed, start, end, props: [...props], scope: element.scope,
      react: classic ? source.slice(react.path.parent.start, react.path.parent.end) + '\n\n' : ''
    };
    element.stop();
  }
  traverse(ast, { JSXElement: inspect, JSXFragment: inspect });
  return result;
}

function registerJsxTools(context, { readyIndex, importResolver, importCandidates, componentProps }) {
  // The Node tests use a minimal VS Code stub, while the extension host supplies these providers.
  if (!vscode.languages.registerCodeActionsProvider) return;
  async function references(document, position, _context, token) {
    const matches = [];
    const ast = syntax(document.getText());
    const index = await readyIndex();
    if (!ast || !index) return matches;
    const origin = componentAt(ast, document.offsetAt(position), document.uri.fsPath, index,
      importResolver(document, index));
    if (!origin || origin.entry.other) return matches;
    const open = new Map(vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file')
      .map(doc => [doc.uri.fsPath, doc]));
    for (const file of index.files()) {
      if (token.isCancellationRequested) return [];
      const uri = vscode.Uri.file(file);
      let source;
      try { source = open.get(file)?.getText() ?? await readFile(file, 'utf8'); }
      catch (error) { if (!['ENOENT', 'EACCES'].includes(error.code)) throw error; continue; }
      if (!source.includes('<')) continue;
      const tree = syntax(source);
      if (!tree) continue;
      const paths = importResolver({ uri }, index);
      traverse(tree, { JSXOpeningElement(tag) {
        const use = tagOrigin(tag, index, file, paths);
        if (use?.path === origin.path && use.entry.local === origin.entry.local) {
          const { start, end } = tag.node.name.loc;
          matches.push(new vscode.Location(uri, new vscode.Range(start.line - 1, start.column, end.line - 1, end.column)));
        }
      } });
    }
    return matches;
  }

  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(selector, {
      async provideCodeActions(document, selection, _context, token) {
        const ast = syntax(document.getText());
        if (!ast) return [];
        const offset = document.offsetAt(selection.start);
        let tag;
        traverse(ast, { JSXElement(node) {
          const opening = node.node.openingElement.name;
          const closing = node.node.closingElement?.name;
          if (inside(opening, offset) || (closing && inside(closing, offset))) tag = node;
        } });
        const opening = tag?.node.openingElement.name;
        if (opening?.type !== 'JSXIdentifier' || !/^[A-Z]/.test(opening.name) || tag.scope.hasBinding(opening.name)) return [];
        const version = document.version;
        const index = await readyIndex();
        if (!index || token.isCancellationRequested || document.version !== version) return [];
        const paths = importResolver(document, index);
        const imports = importContext(ast, opening.start);
        return importCandidates(document, index, opening.name, Infinity).filter(entry => entry.name === opening.name &&
          entry.path !== document.uri.fsPath && entry.definition !== document.uri.fsPath).map(entry => {
          const plan = importPlan(imports, entry.name, entry.specifier, entry.isDefault, entry.path, paths.resolveModule);
          if (!plan) return;
          const action = new vscode.CodeAction('ReactBench import ' + plan.local + ' (' + entry.specifier + ')',
            vscode.CodeActionKind.QuickFix);
          action.edit = new vscode.WorkspaceEdit();
          if (plan.edit) action.edit.insert(document.uri, document.positionAt(plan.edit.offset), plan.edit.text);
          if (plan.local !== opening.name) {
            action.edit.replace(document.uri, range(document, opening), plan.local);
            const closing = tag.node.closingElement?.name;
            if (closing) action.edit.replace(document.uri, range(document, closing), plan.local);
          }
          return action;
        }).filter(Boolean);
      }
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.languages.registerCompletionItemProvider(selector, {
      async provideCompletionItems(document, position, token) {
        const offset = document.offsetAt(position);
        const source = document.getText();
        const prefix = /[\w$-]*$/.exec(source.slice(0, offset))[0];
        const version = document.version;
        const ast = syntax(source) ?? syntax(source.slice(0, offset) + ' />' + source.slice(offset));
        if (!ast) return [];
        let tag;
        traverse(ast, { JSXOpeningElement(node) {
          const opening = node.node;
          if (opening.name.end >= offset || !inside(opening, offset) || source[offset - 1] === '>') return;
          if (opening.attributes.some(attr => attr.start < offset && offset <= attr.end &&
            (attr.type !== 'JSXAttribute' || attr.value || attr.name.start !== offset - prefix.length))) return;
          tag = node;
        } });
        if (!tag) return [];
        const index = await readyIndex();
        if (!index || token.isCancellationRequested || document.version !== version) return [];
        const origin = tagOrigin(tag, index, document.uri.fsPath, importResolver(document, index));
        const binding = tag.node.name.type === 'JSXIdentifier' && tag.scope.getBinding(tag.node.name.name);
        const local = binding?.path.isVariableDeclarator() ? binding.path.node.init : binding?.path.node;
        const written = new Set(tag.node.attributes.filter(attr => attr.start !== offset - prefix.length).map(attr => attr.name?.name));
        return (origin?.entry.props ?? componentProps(local)).filter(name => name.startsWith(prefix) && !written.has(name)).map(name => {
          const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Property);
          item.range = new vscode.Range(document.positionAt(offset - prefix.length), position);
          return item;
        });
      }
    }, ' '),
    vscode.languages.registerReferenceProvider(selector, { provideReferences: references }),
    vscode.commands.registerCommand('reactbench.findUsages', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file') return;
      const { document, selection } = editor;
      const locations = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'ReactBench · JSX kullanımları aranıyor', cancellable: true
      }, (_progress, token) => references(document, selection.active, {}, token));
      if (locations.length) await vscode.commands.executeCommand('editor.action.showReferences',
        document.uri, selection.active, locations);
      else vscode.window.showInformationMessage('ReactBench · JSX kullanımı bulunamadı.');
    }),
    vscode.commands.registerCommand('reactbench.extractComponent', async (requestedName) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file' || !selector.some(item => item.language === editor.document.languageId)) return;
      const { document, selection } = editor;
      const version = document.version;
      const selected = extractSelection(document, selection);
      if (!selected) return vscode.window.showInformationMessage('ReactBench · Bir JSX öğesi veya fragment seçin.');
      function validateName(value) {
        if (!/^[A-Z][\w]*$/.test(value)) return 'Büyük harfle başlayan bir bileşen adı girin.';
        if (selected.scope.hasBinding(value)) return 'Bu ad mevcut kapsamda kullanılıyor.';
      }
      const name = typeof requestedName === 'string' ? requestedName
        : await vscode.window.showInputBox({ prompt: 'Yeni bileşenin adı', validateInput: validateName });
      if (!name || validateName(name) || document.isClosed || document.version !== version) return;
      const file = path.join(path.dirname(document.uri.fsPath), name + '.jsx');
      const uri = vscode.Uri.file(file);
      const ast = syntax(document.getText());
      const plan = importPlan(importContext(ast), name, './' + name + '.jsx', false, file);
      const directive = ast.program.directives.some(item => item.value.value === 'use client') ? '"use client";\n\n' : '';
      const reserved = prop => ['key', 'ref', '__proto__'].includes(prop) || prop.includes('$');
      const ordinary = selected.props.filter(prop => !reserved(prop));
      const special = selected.props.filter(reserved);
      let group = 'captured';
      while (selected.props.includes(group)) group += '_';
      const keys = [...ordinary, ...(special.length ? [group + ': { ' + special.join(', ') + ' }'] : [])];
      const parameters = keys.length ? '{ ' + keys.join(', ') + ' }' : '';
      const attributes = ordinary.map(prop => ' ' + prop + '={' + prop + '}').join('') +
        (special.length ? ' ' + group + '={{ ' + special.join(', ') + ' }}' : '');
      const edit = new vscode.WorkspaceEdit();
      edit.createFile(uri, { overwrite: false, ignoreIfExists: false });
      edit.insert(uri, new vscode.Position(0, 0), directive + selected.react + 'export function ' + name +
        '(' + parameters + ') {\n  return (\n    ' + selected.source + '\n  );\n}\n');
      edit.insert(document.uri, document.positionAt(plan.edit.offset), plan.edit.text);
      edit.replace(document.uri, range(document, selected), '<' + name + attributes + ' />');
      if (!await vscode.workspace.applyEdit(edit)) vscode.window.showWarningMessage('ReactBench · Bileşen çıkarılamadı.');
    })
  );
}
module.exports = { registerJsxTools };
