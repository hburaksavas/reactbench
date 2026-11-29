import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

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
    const names = source === undefined ? [] : this.extract(source, path);
    for (const name of this.#files.get(path) ?? []) {
      const paths = this.#names.get(name);
      paths.delete(path);
      if (paths.size === 0) this.#names.delete(name);
    }
    this.#files.delete(path);
    if (names.length === 0) return;
    const unique = new Set();
    this.#files.set(path, unique);
    for (const entry of names) {
      const name = typeof entry === 'string' ? entry : entry.name;
      if (unique.has(name)) continue;
      unique.add(name);
      let paths = this.#names.get(name);
      if (!paths) this.#names.set(name, paths = new Map());
      paths.set(path, typeof entry !== 'string' && entry.isDefault);
    }
  }

  find(name) {
    return Array.from(this.#names.get(name)?.keys() ?? []);
  }

  search(query, limit = 50) {
    const prefix = query.toLowerCase();
    const matches = [];
    for (const [name, paths] of this.#names) {
      if (!name.toLowerCase().startsWith(prefix)) continue;
      for (const [path, isDefault] of paths) {
        matches.push(isDefault ? { name, path, isDefault } : { name, path });
        if (matches.length === limit) return matches;
      }
    }
    return matches;
  }
}
