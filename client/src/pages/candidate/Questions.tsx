import { useState } from 'react';
import CodeEditor, { LANGUAGE_LABEL } from '../../components/CodeEditor';
import Icon from '../../components/Icon';
import RichText from '../../components/RichText';
import { Badge } from '../../components/ui';
import { runJsTests, type TestResult } from '../../lib/runJs';
import type { Answer, CandidateQuestion } from '../../types';

const show = (v: unknown) => JSON.stringify(v);

export function McqQuestion({ q, answer, onChange }: { q: CandidateQuestion; answer: Answer; onChange: (a: Answer) => void }) {
  return (
    <div>
      <RichText text={q.prompt} className="text-[17px] leading-relaxed text-neutral-950" />
      <p className="mt-4 text-[13px] text-neutral-500">Select one answer. Click a selected answer again to clear it.</p>
      <div className="mt-3 space-y-2" role="radiogroup" aria-label="Answer options">
        {q.options?.map((opt, i) => {
          const selected = answer.choice === i;
          return (
            <button
              key={i}
              role="radio"
              aria-checked={selected}
              onClick={() => onChange({ choice: selected ? null : i })}
              className={`flex w-full items-center gap-3 rounded-md border px-4 py-3 text-left text-[15px] ${
                selected ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-300 bg-white text-neutral-900 hover:border-neutral-950'
              }`}
            >
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-[13px] font-semibold ${selected ? 'border-white bg-white text-neutral-950' : 'border-neutral-400 text-neutral-700'}`}>
                {String.fromCharCode(65 + i)}
              </span>
              <RichText text={opt} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CodingQuestion({ q, answer, onChange }: { q: CandidateQuestion; answer: Answer; onChange: (a: Answer) => void }) {
  const language = q.language ?? 'javascript';
  const [running, setRunning] = useState(false);
  const [run, setRun] = useState<{ results?: TestResult[]; error?: string } | null>(null);
  const examples = q.examples ?? [];
  const autoGraded = language === 'javascript' && !!q.function_name;
  const passed = run?.results?.filter((r) => r.pass).length ?? 0;

  const runExamples = async () => {
    setRunning(true);
    setRun(await runJsTests(answer.code ?? '', q.function_name!, examples));
    setRunning(false);
  };

  return (
    <div>
      <RichText text={q.prompt} className="text-[17px] leading-relaxed text-neutral-950" />

      <div className="mt-4 flex flex-wrap items-center gap-2 text-[13px] text-neutral-600">
        <Badge tone="outline" icon="code">{LANGUAGE_LABEL[language]}</Badge>
        {q.function_name && <span>Implement <code className="rounded bg-neutral-100 px-1 font-mono text-neutral-900">{q.function_name}()</code></span>}
        <span className="text-neutral-400">·</span>
        <span>{autoGraded ? `Graded on ${examples.length + (q.hidden_tests ?? 0)} tests (${q.hidden_tests ?? 0} hidden)` : 'Graded manually by the examiner'}</span>
      </div>

      {examples.length > 0 && (
        <div className="mt-4 overflow-hidden rounded-md border border-neutral-200">
          <div className="border-b border-neutral-200 bg-neutral-50 px-3 py-2 text-2xs font-semibold uppercase tracking-wide text-neutral-500">Examples</div>
          <ul className="divide-y divide-neutral-100 font-mono text-[13px]">
            {examples.map((t, i) => (
              <li key={i} className="px-3 py-2">{q.function_name}({t.args.map(show).join(', ')}) <span className="text-neutral-400">→</span> {show(t.expected)}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4">
        <CodeEditor value={answer.code ?? ''} language={language} height="380px" onChange={(code) => onChange({ code, language })} />
        <p className="mt-1.5 text-xs text-neutral-500">Copy and paste are disabled during the exam. Your code is saved automatically.</p>
      </div>

      {autoGraded && examples.length > 0 && (
        <div className="mt-4 rounded-md border border-neutral-200">
          <div className="flex items-center justify-between gap-3 border-b border-neutral-200 bg-neutral-50 px-3 py-2">
            <span className="text-2xs font-semibold uppercase tracking-wide text-neutral-500">
              Test run {run?.results && `· ${passed}/${run.results.length} passed`}
            </span>
            <button className="btn-secondary btn-sm" onClick={runExamples} disabled={running}>
              <Icon name="play" className="h-3.5 w-3.5" /> {running ? 'Running…' : 'Run examples'}
            </button>
          </div>
          {!run && <p className="px-3 py-3 text-[13px] text-neutral-500">Run your code against the examples above. Hidden tests are only run when you submit.</p>}
          {run?.error && <pre className="whitespace-pre-wrap px-3 py-3 font-mono text-[13px] text-neutral-900">{run.error}</pre>}
          {run?.results && (
            <ul className="divide-y divide-neutral-100 font-mono text-[13px]">
              {run.results.map((r, i) => (
                <li key={i} className="flex items-start gap-3 px-3 py-2">
                  <Badge tone={r.pass ? 'solid' : 'outline'} icon={r.pass ? 'check' : 'x'}>{r.pass ? 'PASS' : 'FAIL'}</Badge>
                  <span className="min-w-0">
                    {q.function_name}({examples[i].args.map(show).join(', ')}) → {r.error ? <em className="not-italic underline">{r.error}</em> : r.output}
                    {!r.pass && !r.error && <span className="text-neutral-500"> (expected {show(examples[i].expected)})</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
