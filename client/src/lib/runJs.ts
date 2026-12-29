import type { TestCase } from '../types';

export interface TestResult { pass: boolean; output?: string; error?: string }

// Candidate code runs in a throwaway Web Worker so infinite loops can be killed.
const WORKER_SRC = `
const deepEqual = (a, b) => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
};
const show = (v) => { try { return v === undefined ? 'undefined' : JSON.stringify(v); } catch { return String(v); } };
self.onmessage = (e) => {
  const { code, fn, tests } = e.data;
  let f;
  try {
    f = new Function(code + '\\n;return typeof ' + fn + ' === "function" ? ' + fn + ' : undefined;')();
  } catch (err) {
    self.postMessage({ error: String(err && err.message || err) });
    return;
  }
  if (typeof f !== 'function') {
    self.postMessage({ error: 'Function "' + fn + '" is not defined' });
    return;
  }
  const results = tests.map((t) => {
    try {
      const out = f(...structuredClone(t.args));
      return { pass: deepEqual(out, t.expected), output: show(out) };
    } catch (err) {
      return { pass: false, error: String(err && err.message || err) };
    }
  });
  self.postMessage({ results });
};
`;

export function runJsTests(code: string, fn: string, tests: TestCase[], timeoutMs = 3000): Promise<{ results?: TestResult[]; error?: string }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
    const worker = new Worker(url);
    const done = (r: { results?: TestResult[]; error?: string }) => {
      window.clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = window.setTimeout(() => done({ error: `Timed out after ${timeoutMs / 1000}s — check for an infinite loop` }), timeoutMs);
    worker.onmessage = (e) => done(e.data);
    worker.onerror = (e) => done({ error: e.message || 'Script error' });
    worker.postMessage({ code, fn, tests });
  });
}
