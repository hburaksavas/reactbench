const path = require('node:path');
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const { resolver } = require('./paths.cjs');

function moduleSpecifier(from, to, root, aliases) {
  return resolver(from, root, aliases).specifier(to);
}

function importContext(ast, position) {
  let scope;
  traverse(ast, {
    Program(node) { scope = node.scope; if (position === undefined) node.stop(); },
    JSXOpeningElement(node) {
      if (node.node.name.start === position) { scope = node.scope; node.stop(); }
    }
  });
  return { scope, tokens: ast.tokens, program: ast.program,
    imports: ast.program.body.filter(node => node.type === 'ImportDeclaration') };
}

function importPlan(context, name, specifier, isDefault, target, resolveModule) {
  if (!specifier) return;
  const { program, imports, scope } = context;
  const same = imports.filter(node => node.source.value === specifier ||
    (target && resolveModule?.(node.source.value) === target));
  for (const node of same) {
    for (const item of node.specifiers) {
      const imported = item.type === 'ImportDefaultSpecifier' ? 'default' : item.imported?.name;
      const local = item.local.name;
      if (imported === (isDefault ? 'default' : name) && scope.getBinding(local)?.path.node === item) {
        return { local };
      }
    }
  }
  let local = name;
  if (scope.hasBinding(local)) {
    const dir = path.basename(path.dirname(target ?? specifier));
    const stem = dir.replace(/(^|[^a-z0-9]+)([a-z0-9])/gi, (_, boundary, ch) => ch.toUpperCase())
      .replace(/[^a-z0-9]/gi, '');
    const base = (/^[A-Z]/.test(stem) ? stem : 'Imported') + name;
    local = base;
    for (let n = 2; scope.hasBinding(local); n++) local = base + n;
  }
  const named = local === name ? name : name + ' as ' + local;
  for (const node of same) {
    const first = node.specifiers[0];
    const lastNamed = node.specifiers.filter(item => item.type === 'ImportSpecifier').at(-1);
    if (!isDefault && lastNamed) return { local, edit: { offset: lastNamed.end, text: ', ' + named } };
    const emptyBrace = !lastNamed && context.tokens.find(token =>
      token.start > node.start && token.end <= node.source.start && token.type.label === '{');
    if (!isDefault && emptyBrace) return { local, edit: { offset: emptyBrace.end, text: ' ' + named + ' ' } };
    if (!first && !emptyBrace) {
      const clause = isDefault ? local : '{ ' + named + ' }';
      return { local, edit: { offset: node.source.start, text: ' ' + clause + ' from ' } };
    }
    if (!isDefault && first?.type === 'ImportDefaultSpecifier' && node.specifiers.length === 1) {
      return { local, edit: { offset: first.end, text: ', { ' + named + ' }' } };
    }
    if (isDefault && first?.type !== 'ImportDefaultSpecifier') {
      return { local, edit: { offset: node.start + 'import'.length, text: ' ' + local + ',' } };
    }
  }
  const offset = imports.at(-1)?.end ?? program.directives.at(-1)?.end ?? program.interpreter?.end ?? 0;
  const binding = isDefault ? local : `{ ${named} }`;
  const statement = `import ${binding} from ${JSON.stringify(specifier)};`;
  return { local, edit: { offset, text: offset ? '\n' + statement : statement + '\n' } };
}

function importEdit(source, name, specifier, isDefault = false, target, resolveModule) {
  if (!specifier) return;
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx'], tokens: true });
  return importPlan(importContext(ast), name, specifier, isDefault, target, resolveModule)?.edit;
}

module.exports = { moduleSpecifier, importEdit, importContext, importPlan };
