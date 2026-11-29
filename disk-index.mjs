import { readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const excluded = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage']);

export function isSourcePath(root, file) {
  const path = relative(root, file);
  return !isAbsolute(path) && /\.jsx?$/.test(path)
    && !path.split(sep).slice(0, -1).some((segment) => segment === '..' || excluded.has(segment));
}

async function* sourcePaths(root, signal) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    signal?.throwIfAborted();
    const path = join(root, entry.name);
    if (entry.isDirectory() && !excluded.has(entry.name)) {
      yield* sourcePaths(path, signal);
    } else if (entry.isFile() && /\.jsx?$/.test(entry.name)) {
      yield path;
    }
  }
}

export class DiskIndex {
  #files = new Map();
  #names = new Map();
  #stars = new Map();
  #overlays = new Map();

  constructor(extract) {
    this.extract = extract;
  }

  async scan(root, { signal, concurrency = 32 } = {}) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64) {
      throw new RangeError('concurrency must be an integer from 1 to 64');
    }
    signal?.throwIfAborted();
    let batch = [];
    for await (const path of sourcePaths(root, signal)) {
      batch.push(path);
      if (batch.length === concurrency) {
        await this.#refreshBatch(batch, signal);
        batch = [];
      }
    }
    await this.#refreshBatch(batch, signal);
  }

  async #refreshBatch(paths, signal) {
    const results = await Promise.allSettled(paths.map((path) => this.refresh(path, { signal })));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  async refresh(path, { signal } = {}) {
    path = resolve(path);
    let source;
    try {
      source = await readFile(path, { encoding: 'utf8', signal });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    signal?.throwIfAborted();
    this.#replace(path, this.#overlays.get(path) ?? source);
  }

  async overlay(path, source, options) {
    path = resolve(path);
    if (source === undefined) {
      this.#overlays.delete(path);
      return this.refresh(path, options);
    }
    this.#overlays.set(path, source);
    this.#replace(path, source);
  }

  files() { return this.#files.keys(); }
  hasFile(path) { return this.#files.has(path); }
  localOrigin(path, local) {
    for (const entry of this.#files.get(path)?.values() ?? []) {
      if (!entry.from && !entry.other && entry.local === local) return { path, entry };
    }
  }

  #replace(path, source) {
    const names = source === undefined ? [] : this.extract(source, path);
    const previous = this.#files.get(path);
    for (const { name } of previous?.values() ?? []) {
      const paths = this.#names.get(name);
      if (!paths) continue;
      paths.delete(path);
      if (paths.size === 0) this.#names.delete(name);
    }
    this.#files.delete(path);
    this.#stars.delete(path);
    if (source === undefined) return;
    const exports = new Map();
    this.#files.set(path, exports);
    for (const value of names) {
      const entry = typeof value === 'string' ? { name: value } : value;
      if (entry.star) {
        if (!this.#stars.has(path)) this.#stars.set(path, []);
        this.#stars.get(path).push(entry.from);
        continue;
      }
      const { name } = entry;
      exports.set(entry.isDefault ? 'default' : name, entry);
      if (entry.other) continue;
      let paths = this.#names.get(name);
      if (!paths) this.#names.set(name, paths = new Map());
      if (!entry.isDefault || !paths.has(path)) paths.set(path, entry);
    }
  }

  #source(path, from) {
    const base = resolve(dirname(path), from);
    return [base, base + '.js', base + '.jsx', join(base, 'index.js'), join(base, 'index.jsx')]
      .find(file => this.#files.has(file));
  }

  #origins(path, exported, seen, found) {
    if (!path) return;
    const key = JSON.stringify([path, exported]);
    if (seen.has(key)) return;
    seen.add(key);
    const entry = this.#files.get(path)?.get(exported);
    if (entry?.from) this.#origins(this.#source(path, entry.from), entry.imported, seen, found);
    else if (entry) found.set(JSON.stringify([path, entry.local ?? exported]), { path, entry });
    else if (exported !== 'default') {
      for (const from of this.#stars.get(path) ?? []) this.#origins(this.#source(path, from), exported, seen, found);
    }
  }

  originAt(path, exported) {
    if (!this.#stars.has(path)) {
      const entry = this.#files.get(path)?.get(exported);
      if (entry && !entry.from) return { path, entry };
    }
    const found = new Map();
    this.#origins(path, exported, new Set(), found);
    if (found.size === 1) return found.values().next().value;
  }

  exportAt(path, exported) {
    const origin = this.originAt(path, exported);
    if (!origin || origin.entry.other) return;
    const name = exported === 'default' ? origin.entry.name : exported;
    return { name, path, ...(exported === 'default' && { isDefault: true }),
      ...(path !== origin.path && { definition: origin.path }) };
  }

  find(name) {
    const paths = new Set();
    for (const [path, entry] of this.#names.get(name) ?? []) {
      if (this.exportAt(path, entry.isDefault ? 'default' : name)) paths.add(path);
    }
    if (/^[A-Z]/.test(name)) {
      for (const path of this.#stars.keys()) if (this.exportAt(path, name)) paths.add(path);
    }
    return [...paths];
  }

  search(query, limit = 50) {
    const prefix = query.toLowerCase();
    const matches = [];
    for (const [name, paths] of this.#names) {
      if (!name.toLowerCase().startsWith(prefix)) continue;
      for (const [path, entry] of paths) {
        const match = this.exportAt(path, entry.isDefault ? 'default' : name);
        if (!match) continue;
        matches.push(match);
        if (matches.length === limit) return matches;
      }
      if (!/^[A-Z]/.test(name)) continue;
      for (const path of this.#stars.keys()) {
        if (paths.has(path) && !paths.get(path).isDefault) continue;
        const match = this.exportAt(path, name);
        if (match) matches.push(match);
        if (matches.length === limit) return matches;
      }
    }
    return matches;
  }
}
