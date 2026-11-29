import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, unlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DiskIndex } from './disk-index.mjs';
import { parse } from '@babel/parser';

const count = Number(process.argv[2] ?? 1000);
if (!Number.isSafeInteger(count) || count < 1) throw new Error('Use a positive file count.');
const root = await mkdtemp(join(tmpdir(), 'reactbench-'));
const component = (name) => `export function ${name}() { return <div />; }\n`;
try {
  await mkdir(join(root, 'node_modules'));
  await writeFile(join(root, 'node_modules', 'hidden.js'), component('Hidden'));
  for (let i = 0; i < count; i++) {
    await writeFile(join(root, `component-${i}.js`), component(`Component${i}`));
  }
  // The benchmark fixtures use named function exports.
  const index = new DiskIndex((source) => {
    const { program } = parse(source, { sourceType: 'module', plugins: ['jsx'] });
    return program.body
      .filter((node) => node.type === 'ExportNamedDeclaration'
        && node.declaration?.type === 'FunctionDeclaration')
      .map((node) => node.declaration.id.name);
  });
  const started = performance.now();
  await index.scan(root, { concurrency: Number(process.argv[3] ?? 32) });
  const initialScanMs = performance.now() - started;
  const file = join(root, 'component-0.js');
  assert.deepEqual(index.find('Component0'), [file]);
  assert.deepEqual(index.find('Hidden'), []);
  const samples = [];
  for (let i = 0; i < 100; i++) {
    const name = i % 2 ? 'Updated' : 'Component0';
    await writeFile(file, component(name));
    const refresh = performance.now();
    await index.refresh(file);
    samples.push(performance.now() - refresh);
    assert.deepEqual(index.find(name), [file]);
    assert.deepEqual(index.find(i % 2 ? 'Component0' : 'Updated'), []);
  }
  await unlink(file);
  await index.refresh(file);
  assert.deepEqual(index.find('Updated'), []);
  samples.sort((a, b) => a - b);
  console.log({ count, initialScanMs, refreshP95Ms: samples[94] });
} finally {
  await rm(root, { recursive: true });
}
