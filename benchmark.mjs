import { performance } from 'node:perf_hooks';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

if (isMainThread) {
  for (const count of [1_000, 10_000, 50_000]) {
    const worker = new Worker(new URL(import.meta.url));
    const request = (message) => new Promise((resolve, reject) => {
      const onError = (error) => {
        worker.off('message', onMessage);
        reject(error);
      };
      const onMessage = (result) => {
        worker.off('error', onError);
        resolve(result);
      };
      worker.once('error', onError);
      worker.once('message', onMessage);
      worker.postMessage(message);
    });
    try {
      const started = performance.now();
      await request({ count });
      const initializationMs = performance.now() - started;
      const samples = [];
      for (let i = 0; i < 200; i++) {
        const name = `Component${(i * 997) % count}`;
        const started = performance.now();
        const path = await request({ name });
        samples.push(performance.now() - started);
        if (path !== `src/${name}.js`) throw new Error(`Missing ${name}`);
      }
      samples.sort((a, b) => a - b);
      console.log(JSON.stringify({ entries: count, initializationMs: +initializationMs.toFixed(2), exactLookupP95Ms: +samples[189].toFixed(3) }));
    } finally {
      await worker.terminate();
    }
  }
} else {
  const index = new Map();
  parentPort.on('message', ({ count, name }) => {
    if (count === undefined) {
      parentPort.postMessage(index.get(name));
      return;
    }
    for (let i = 0; i < count; i++) {
      const component = `Component${i}`;
      index.set(component, `src/${component}.js`);
    }
    parentPort.postMessage(index.size);
  });
}
