import { useState, type FormEvent } from 'react';
import CodeEditor, { LANGUAGE_LABEL } from '../../components/CodeEditor';
import Icon from '../../components/Icon';
import { Alert } from '../../components/ui';
import type { AdminQuestion, Language, TestCase } from '../../types';

interface TestRow { args: string; expected: string; hidden: boolean }

const toRow = (t: TestCase): TestRow => ({ args: JSON.stringify(t.args), expected: JSON.stringify(t.expected), hidden: !!t.hidden });

export type QuestionDraft = Omit<AdminQuestion, 'id' | 'assessment_id' | 'position'>;

export default function QuestionForm({ initial, type, onSave, onCancel }: {
  initial?: AdminQuestion;
  type: 'mcq' | 'coding';
  onSave: (q: QuestionDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [points, setPoints] = useState(initial?.points ?? (type === 'coding' ? 5 : 1));
  const [options, setOptions] = useState<string[]>(initial?.options?.length ? initial.options : ['', '', '', '']);
  const [correct, setCorrect] = useState<number>(initial?.correct_index ?? 0);
  const [language, setLanguage] = useState<Language>(initial?.language ?? 'javascript');
  const [fnName, setFnName] = useState(initial?.function_name ?? '');
  const [starter, setStarter] = useState(initial?.starter_code ?? 'function solve(input) {\n  // your code here\n}\n');
  const [tests, setTests] = useState<TestRow[]>(initial?.test_cases?.map(toRow) ?? [{ args: '[]', expected: '', hidden: false }]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    let test_cases: TestCase[] = [];
    if (type === 'coding') {
      try {
        test_cases = tests
          .filter((t) => t.args.trim() || t.expected.trim())
          .map((t, i) => {
            const args = JSON.parse(t.args || '[]');
            if (!Array.isArray(args)) throw new Error(`Test ${i + 1}: arguments must be a JSON array, e.g. [[1,2,3]]`);
            if (!t.expected.trim()) throw new Error(`Test ${i + 1}: expected output is required`);
            return { args, expected: JSON.parse(t.expected), hidden: t.hidden };
          });
      } catch (err) {
        setError(err instanceof SyntaxError ? `Invalid JSON in test cases: ${err.message}` : (err as Error).message);
        return;
      }
    }
    setSaving(true);
    try {
      await onSave({
        type, prompt, points,
        options: type === 'mcq' ? options : [],
        correct_index: type === 'mcq' ? correct : null,
        language: type === 'coding' ? language : null,
        function_name: type === 'coding' ? fnName : null,
        starter_code: type === 'coding' ? starter : null,
        test_cases,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const updateTest = (i: number, patch: Partial<TestRow>) => setTests((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-[1fr_100px]">
        <div>
          <label className="label">Question</label>
          <textarea className="input" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} required placeholder="Use `backticks` for inline code" />
        </div>
        <div>
          <label className="label">Points</label>
          <input className="input" type="number" min={0} value={points} onChange={(e) => setPoints(Number(e.target.value))} />
        </div>
      </div>

      {type === 'mcq' ? (
        <div>
          <label className="label">Options — select the correct one</label>
          <div className="space-y-2">
            {options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type="radio" name="correct" className="h-4 w-4 accent-neutral-950" checked={correct === i} onChange={() => setCorrect(i)} aria-label={`Option ${i + 1} is correct`} />
                <span className="w-5 text-sm font-semibold">{String.fromCharCode(65 + i)}</span>
                <input className="input" value={o} onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Option ${i + 1}`} />
                {options.length > 2 && (
                  <button type="button" className="btn-ghost btn-icon" onClick={() => { setOptions(options.filter((_, j) => j !== i)); if (correct >= i && correct > 0) setCorrect(correct - 1); }} aria-label="Remove option"><Icon name="x" /></button>
                )}
              </div>
            ))}
          </div>
          {options.length < 8 && <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => setOptions([...options, ''])}><Icon name="plus" /> Add option</button>}
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Language</label>
              <select className="input" value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
                {(Object.keys(LANGUAGE_LABEL) as Language[]).map((l) => <option key={l} value={l}>{LANGUAGE_LABEL[l]}</option>)}
              </select>
              <p className="mt-1 text-xs text-neutral-500">{language === 'javascript' ? 'Auto-graded against the test cases.' : 'Graded manually from the results page.'}</p>
            </div>
            <div>
              <label className="label">Function name</label>
              <input className="input font-mono" value={fnName} onChange={(e) => setFnName(e.target.value)} placeholder="e.g. sumArray" required={language === 'javascript'} />
            </div>
          </div>
          <div>
            <label className="label">Starter code</label>
            <CodeEditor value={starter} onChange={setStarter} language={language} height="160px" />
          </div>
          <div>
            <label className="label">Test cases (JSON)</label>
            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_1fr_70px_32px] gap-2 text-2xs font-semibold uppercase tracking-wide text-neutral-500">
                <span>Arguments array</span><span>Expected result</span><span>Hidden</span><span />
              </div>
              {tests.map((t, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_70px_32px] items-center gap-2">
                  <input className="input font-mono text-xs" value={t.args} onChange={(e) => updateTest(i, { args: e.target.value })} placeholder='[[1, 2, 3]]' />
                  <input className="input font-mono text-xs" value={t.expected} onChange={(e) => updateTest(i, { expected: e.target.value })} placeholder="6" />
                  <label className="flex justify-center"><input type="checkbox" className="h-4 w-4 accent-neutral-950" checked={t.hidden} onChange={(e) => updateTest(i, { hidden: e.target.checked })} /></label>
                  <button type="button" className="btn-ghost btn-icon" onClick={() => setTests(tests.filter((_, j) => j !== i))} aria-label="Remove test"><Icon name="x" /></button>
                </div>
              ))}
            </div>
            <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => setTests([...tests, { args: '[]', expected: '', hidden: true }])}><Icon name="plus" /> Add test</button>
            <p className="mt-1 text-xs text-neutral-500">Visible tests are shown to the candidate as examples; hidden ones are only used for grading.</p>
          </div>
        </>
      )}

      {error && <Alert>{error}</Alert>}
      <div className="-mx-5 -mb-4 flex justify-end gap-2 border-t border-neutral-200 bg-neutral-50 px-5 py-3">
        <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>
        <button className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save question'}</button>
      </div>
    </form>
  );
}
