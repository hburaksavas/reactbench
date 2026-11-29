const path = require('node:path');
const { statSync } = require('node:fs');
const { getTsconfig, createPathsMatcher } = require('get-tsconfig');

const slash = (value) => value.split(path.sep).join('/');
function capture(pattern, value) {
  const star = pattern.indexOf('*');
  if (star < 0) return pattern === value ? '' : undefined;
  const end = pattern.slice(star + 1);
  if (value.startsWith(pattern.slice(0, star)) && value.endsWith(end) && value.length >= star + end.length) {
    return value.slice(star, value.length - end.length);
  }
}

function resolver(from, root, aliases = {}, hasFile = () => false, preferred = []) {
  let config, match;
  try {
    config = getTsconfig(path.dirname(from), 'jsconfig.json');
    if (config && !path.relative(root, config.path).split(path.sep).includes('..')) {
      match = createPathsMatcher(config);
    }
  } catch { /* Invalid or incomplete config: use explicit aliases and relative paths. */ }
  // Matching the pattern itself preserves its wildcard and the base of inherited paths.
  const patterns = match ? Object.keys(config.config.compilerOptions?.paths ?? {})
    .flatMap(key => match(key).map(pattern => [key, slash(path.normalize(pattern))])) : [];
  const manual = Object.entries(aliases).filter(([key, dir]) => key && typeof dir === 'string')
    .map(([key, dir]) => [key.replace(/\/$/, ''), path.resolve(root, dir)]);
  const byDirectory = [...manual].sort((a, b) => b[1].length - a[1].length);
  const byAlias = [...manual].sort(([a], [b]) => b.length - a.length);
  const cache = new Map();
  function resolveModule(id) {
    if (cache.has(id)) return cache.get(id);
    const mapped = byAlias.find(([key]) => id === key || id.startsWith(key + '/'));
    const candidates = mapped ? [path.join(mapped[1], id.slice(mapped[0].length))]
      : id.startsWith('.') ? [path.resolve(path.dirname(from), id)] : match?.(id) ?? [];
    for (const candidate of candidates) {
      for (const suffix of ['', '.js', '.jsx', '/index.js', '/index.jsx']) {
        const file = path.normalize(candidate + suffix);
        if (hasFile(file) || statSync(file, { throwIfNoEntry: false })?.isFile()) {
          cache.set(id, file);
          return file;
        }
      }
    }
    cache.set(id, undefined);
  }
  function specifier(target) {
    if (from === target) return;
    const entrypoint = preferred.find(id => resolveModule(id) === target);
    if (entrypoint) return entrypoint;
    const barrel = /^index\.jsx?$/.test(path.basename(target));
    const forms = barrel ? [path.dirname(target), target] : [target];
    for (const [key, dir] of byDirectory) {
      for (const form of forms) {
        const rel = slash(path.relative(dir, form));
        if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) continue;
        const id = rel ? key + '/' + rel : key;
        if (form === target || resolveModule(id) === target) return id;
      }
    }
    for (const [key, pattern] of patterns) {
      for (const form of [...forms, target.replace(/\.jsx?$/, '')]) {
        const part = capture(pattern, slash(form));
        if (part === undefined) continue;
        const id = key.replace('*', () => part);
        if (resolveModule(id) === target) return id;
      }
    }
    for (const form of forms) {
      const rel = slash(path.relative(path.dirname(from), form));
      if (path.isAbsolute(rel)) return;
      const id = rel.startsWith('../') ? rel : './' + rel;
      if (form === target || resolveModule(id) === target) return id;
    }
  }
  return { resolveModule, specifier };
}
module.exports = { resolver };
