import vm from 'node:vm';

// NOTE: node:vm is not a security sandbox. It is fine for a locally run exam
// server; move coding execution to an isolated runner before hosting publicly.

const deepEqual = (a, b) => {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
};

const show = (v) => {
  try { return v === undefined ? 'undefined' : JSON.stringify(v); } catch { return String(v); }
};

export function runJsTests(code, functionName, tests) {
  return tests.map((t) => {
    try {
      const ctx = vm.createContext({ console: { log() {}, error() {}, warn() {} } });
      vm.runInContext(code, ctx, { timeout: 1000 });
      ctx.__args = structuredClone(t.args ?? []);
      const out = vm.runInContext(`${functionName}(...__args)`, ctx, { timeout: 1000 });
      return { pass: deepEqual(out, t.expected), output: show(out), hidden: !!t.hidden };
    } catch (err) {
      return { pass: false, error: String(err?.message || err), hidden: !!t.hidden };
    }
  });
}

// Returns { auto_score, result } for one question/answer pair.
export function gradeAnswer(question, answer) {
  if (question.type === 'mcq') {
    const correct = answer?.choice != null && Number(answer.choice) === question.correct_index;
    return { auto_score: correct ? question.points : 0, result: { correct } };
  }

  const tests = question.test_cases || [];
  const code = answer?.code ?? '';
  if (question.language !== 'javascript' || !tests.length || !question.function_name) {
    return { auto_score: null, result: { manual: true } };
  }
  if (!code.trim()) return { auto_score: 0, result: { tests: [], passed: 0, total: tests.length } };

  const results = runJsTests(code, question.function_name, tests);
  const passed = results.filter((r) => r.pass).length;
  return {
    auto_score: Math.round((question.points * passed / tests.length) * 100) / 100,
    result: { tests: results, passed, total: tests.length },
  };
}
