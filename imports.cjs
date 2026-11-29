const path = require('node:path');
const { parse } = require('@babel/parser');

function moduleSpecifier(from, to, root, aliases = {}) {
  if (path.relative(from, to) === '') return undefined;
  const mappings = Object.entries(aliases)
    .filter(([name, target]) => name && typeof target === 'string')
    .map(([name, target]) => [name, path.resolve(root, target)])
    .sort((a, b) => b[1].length - a[1].length);
  for (const [name, directory] of mappings) {
    const relative = path.relative(directory, to);
    if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      return name.replace(/\/$/, '') + '/' + relative.split(path.sep).join('/');
    }
  }
  const relative = path.relative(path.dirname(from), to);
  if (!relative || path.isAbsolute(relative)) return undefined;
  const normalized = relative.split(path.sep).join('/');
  return normalized.startsWith('../') ? normalized : './' + normalized;
}

function importEdit(source, name, specifier, isDefault = false) {
  if (!specifier) return undefined;
  const { program } = parse(source, { sourceType: 'module', plugins: ['jsx'] });
  return importEditForProgram(program, name, specifier, isDefault);
}

function importEditForProgram(program, name, specifier, isDefault) {
  if (!specifier) return undefined;
  const imports = program.body.filter((node) => node.type === 'ImportDeclaration');
  if (imports.some((node) => node.specifiers.some((item) => item.local.name === name))) return undefined;
  const offset = imports.at(-1)?.end ?? program.directives.at(-1)?.end ?? program.interpreter?.end ?? 0;
  const binding = isDefault ? name : `{ ${name} }`;
  const statement = `import ${binding} from ${JSON.stringify(specifier)};`;
  return { offset, text: offset ? '\n' + statement : statement + '\n' };
}

module.exports = { moduleSpecifier, importEdit, importEditForProgram };
