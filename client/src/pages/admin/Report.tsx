import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, fileUrl } from '../../api';
import CodeEditor from '../../components/CodeEditor';
import Icon from '../../components/Icon';
import RichText from '../../components/RichText';
import { Alert, Badge, Empty, Modal, PageHeader, PageLoading, SeverityBadge, Stat, StatusBadge, Tabs, VerdictBadge } from '../../components/ui';
import { fmtClock, fmtDateTime, fmtDuration } from '../../lib/format';
import { CATEGORIES, eventLabel, type Category } from '../../proctoring/eventTypes';
import type { AdminAssessment, AdminQuestion, Answer, AutoReason, ProctorEventRow, ScreenCapture, SessionStatus, Verdict } from '../../types';

interface ReportQuestion extends AdminQuestion {
  answer_id: number | null;
  answer: Answer | null;
  auto_score: number | null;
  manual_score: number | null;
  result: { correct?: boolean; manual?: boolean; passed?: number; total?: number; tests?: { pass: boolean; output?: string; error?: string; hidden: boolean }[] } | null;
  /** Time on the question while the exam page was visible, and how often it was opened. */
  time_ms: number;
  visits: number;
}

const isAnswered = (q: ReportQuestion) =>
  q.type === 'mcq' ? q.answer?.choice != null : !!q.answer?.code?.trim() && q.answer.code.trim() !== (q.starter_code ?? '').trim();

/** Per-question time for one assessment: a bar per question, scaled to the longest. */
function TimeTable({ questions }: { questions: ReportQuestion[] }) {
  const max = Math.max(1, ...questions.map((q) => q.time_ms));
  const total = questions.reduce((t, q) => t + q.time_ms, 0);
  const answered = questions.filter((q) => q.time_ms > 0);
  const avg = answered.length ? total / answered.length : 0;
  if (total === 0) {
    return <p className="px-5 py-4 text-[13px] text-neutral-500">No time was recorded for this assessment.</p>;
  }
  return (
    <div className="px-5 py-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="section-label">Time per question</div>
        <div className="text-[13px] text-neutral-600">
          Total {fmtDuration(total)} · average {fmtDuration(avg)} per question opened
        </div>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th className="w-10">#</th>
            <th>Type</th>
            <th className="w-[45%]">Time spent</th>
            <th className="text-right">Opened</th>
            <th>Answer</th>
            <th className="text-right">Score</th>
          </tr>
        </thead>
        <tbody>
          {questions.map((q, i) => {
            const score = q.manual_score ?? q.auto_score;
            return (
              <tr key={q.id}>
                <td className="font-semibold tabular-nums">{i + 1}</td>
                <td className="text-neutral-700">{q.type === 'mcq' ? 'Multiple choice' : 'Coding'}</td>
                <td>
                  <div className="flex items-center gap-3">
                    <div className="h-2 flex-1 overflow-hidden rounded-sm bg-neutral-100" aria-hidden="true">
                      <div className="h-full bg-neutral-950" style={{ width: `${(q.time_ms / max) * 100}%` }} />
                    </div>
                    <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums text-neutral-900">{q.time_ms ? fmtDuration(q.time_ms) : '—'}</span>
                  </div>
                </td>
                <td className="text-right tabular-nums text-neutral-700">{q.visits ? `${q.visits}×` : '—'}</td>
                <td className="text-neutral-700">{isAnswered(q) ? 'Answered' : 'Not answered'}</td>
                <td className="text-right font-mono text-xs tabular-nums">{score == null ? '—' : score}/{q.points}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface AssessmentSummary {
  assessment: number;
  status: string;
  riskScore?: number;
  verdict?: Verdict;
  lines: string[];
  byCategory?: Record<Category, number>;
}

interface ReportData {
  session: {
    id: number; status: SessionStatus; reference_photo: string | null;
    a1_started_at: number | null; a1_submitted_at: number | null; break_ends_at: number | null;
    a2_started_at: number | null; a2_submitted_at: number | null;
    a1_auto_reason: AutoReason; a2_auto_reason: AutoReason;
  };
  candidate: { id: number; name: string; email: string };
  exam: { id: number; title: string; break_minutes: number; max_violations: number; require_screen_share: number };
  screens: ScreenCapture[];
  metrics: Record<string, Record<string, number>>;
  events: ProctorEventRow[];
  sections: (Omit<AdminAssessment, 'questions'> & { questions: ReportQuestion[]; total_points: number; scored_points: number })[];
  summary: { riskScore: number; verdict: Verdict; overview: string; assessments: AssessmentSummary[]; highlights: number[] };
}

type Tab = 'overview' | 'incidents' | 'screen' | 'answers';

const SCREEN_REASON: Record<ScreenCapture['reason'], string> = {
  interval: 'Regular capture',
  focus_lost: 'Focus left the exam',
  share_started: 'Sharing started',
};
const show = (v: unknown) => JSON.stringify(v);
const AUTO_LABEL = { time: 'Auto-submitted: time limit', violations: 'Auto-submitted: violation limit' } as const;

function ScoreInput({ q, onSaved }: { q: ReportQuestion; onSaved: () => void }) {
  const [value, setValue] = useState(q.manual_score?.toString() ?? '');
  if (!q.answer_id) return null;
  const save = async () => {
    await api.put(`/admin/answers/${q.answer_id}/score`, { manual_score: value === '' ? null : Number(value) });
    onSaved();
  };
  return (
    <div className="no-print flex items-center gap-2 text-[13px]">
      <label className="text-neutral-600" htmlFor={`score-${q.id}`}>Manual score</label>
      <input id={`score-${q.id}`} className="input h-8 w-20" type="number" min={0} max={q.points} step="0.5" value={value} onChange={(e) => setValue(e.target.value)} placeholder="—" />
      <span className="text-neutral-500">/ {q.points}</span>
      <button className="btn-secondary btn-sm" onClick={save}>Save</button>
    </div>
  );
}

function AnswerBlock({ q, index, onSaved }: { q: ReportQuestion; index: number; onSaved: () => void }) {
  const score = q.manual_score ?? q.auto_score;
  return (
    <div className="space-y-3 px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 gap-3">
          <span className="w-6 shrink-0 text-right text-sm font-semibold tabular-nums text-neutral-400">{index + 1}.</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="outline" icon={q.type === 'mcq' ? 'list' : 'code'}>{q.type === 'mcq' ? 'Multiple choice' : 'Coding'}</Badge>
              <span className="inline-flex items-center gap-1 text-xs text-neutral-500">
                <Icon name="clock" className="h-3.5 w-3.5" />
                {q.time_ms ? `${fmtDuration(q.time_ms)} spent · opened ${q.visits}×` : 'No time recorded'}
              </span>
            </div>
            <RichText text={q.prompt} className="mt-1.5 text-sm text-neutral-900" />
          </div>
        </div>
        <span className={`shrink-0 rounded border px-2 py-0.5 font-mono text-[13px] font-semibold tabular-nums ${score === q.points ? 'border-neutral-950 bg-neutral-950 text-white' : 'border-neutral-300'}`}>
          {score == null ? '—' : score}/{q.points}
        </span>
      </div>

      {q.type === 'mcq' ? (
        <ol className="ml-9 grid gap-1 text-[13px] sm:grid-cols-2">
          {q.options.map((o, j) => {
            const chosen = q.answer?.choice === j;
            const correct = q.correct_index === j;
            return (
              <li key={j} className={`flex items-center justify-between gap-2 rounded border px-2 py-1 ${chosen ? 'border-neutral-950 font-medium' : 'border-transparent bg-neutral-50'}`}>
                <span>{String.fromCharCode(65 + j)}. {o}</span>
                <span className="flex shrink-0 gap-1">
                  {chosen && <Badge tone="muted">Chosen</Badge>}
                  {correct && <Badge tone="solid" icon="check">Correct</Badge>}
                </span>
              </li>
            );
          })}
          {q.answer?.choice == null && <li className="text-neutral-500">Not answered</li>}
        </ol>
      ) : (
        <div className="ml-9 space-y-2">
          {q.answer?.code ? <CodeEditor value={q.answer.code} language={q.language ?? 'javascript'} readOnly height="auto" /> : <p className="text-[13px] text-neutral-500">Not answered</p>}
          {q.result?.tests && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[13px] text-neutral-600">Tests {q.result.passed}/{q.result.total}:</span>
              {q.result.tests.map((t, i) => (
                <span key={i} title={t.error ?? `output ${t.output}, expected ${show(q.test_cases[i]?.expected)}`}>
                  <Badge tone={t.pass ? 'solid' : 'outline'} icon={t.pass ? 'check' : 'x'}>#{i + 1}{t.hidden ? ' hidden' : ''}</Badge>
                </span>
              ))}
            </div>
          )}
          {q.result?.manual && <p className="text-[13px] text-neutral-500">{q.language} answers are graded manually — enter a score below.</p>}
          <ScoreInput q={q} onSaved={onSaved} />
        </div>
      )}
    </div>
  );
}

export default function Report() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('overview');
  const [filter, setFilter] = useState<{ assessment: 0 | 1 | 2; category: Category | 'all'; serious: boolean }>({ assessment: 0, category: 'all', serious: false });
  const [zoom, setZoom] = useState<ProctorEventRow | null>(null);
  const [screenZoom, setScreenZoom] = useState<ScreenCapture | null>(null);

  const load = useCallback(() => {
    api.get<ReportData>(`/admin/sessions/${id}/report`).then(setData).catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  const events = useMemo(
    () => (data?.events ?? []).filter((e) =>
      (!filter.assessment || e.assessment === filter.assessment) &&
      (filter.category === 'all' || e.category === filter.category) &&
      (!filter.serious || e.severity === 'high')),
    [data, filter],
  );

  if (!data) return error ? <Alert>{error}</Alert> : <PageLoading />;

  const { summary, session, candidate, exam, sections } = data;
  const highlights = summary.highlights.map((hid) => data.events.find((e) => e.id === hid)).filter((e): e is ProctorEventRow => !!e?.snapshot);
  const totalScore = Math.round(sections.reduce((s, x) => s + x.scored_points, 0) * 100) / 100;
  const totalPoints = sections.reduce((s, x) => s + x.total_points, 0);
  const metric = (n: number, k: string) => data.metrics[n]?.[k] ?? 0;
  const facePct = (n: number) => (metric(n, 'samples') ? `${Math.round((metric(n, 'faceVisible') / metric(n, 'samples')) * 100)}%` : '—');

  const action = async (path: string, confirmText?: string) => {
    if (confirmText && !confirm(confirmText)) return false;
    await api.post(path).catch((e) => alert(e.message));
    load();
    return true;
  };

  return (
    <div>
      <PageHeader
        title={candidate.name}
        description={`${candidate.email} · ${exam.title}`}
        back={{ to: '/admin/results', label: 'Results' }}
        actions={
          <>
            {session.status === 'break' && <button className="btn-secondary" onClick={() => action(`/admin/sessions/${session.id}/skip-break`)}>End break now</button>}
            <button className="btn-secondary" onClick={() => action(`/admin/sessions/${session.id}/reset`, `Reset ${candidate.name}'s attempt? All answers, incidents and snapshots will be deleted.`).then((done) => done && navigate('/admin/results'))}>
              <Icon name="reset" /> Reset attempt
            </button>
            <button className="btn-secondary" onClick={() => window.print()}><Icon name="printer" /> Print</button>
          </>
        }
      />

      <section className="card mb-6 flex flex-wrap items-center gap-6 p-5">
        {session.reference_photo
          ? <img src={fileUrl(session.reference_photo)} alt="Enrolled reference" className="h-20 w-20 rounded-md border border-neutral-200 object-cover" />
          : <div className="flex h-20 w-20 items-center justify-center rounded-md border border-neutral-200 bg-neutral-50 text-neutral-400"><Icon name="user" className="h-7 w-7" /></div>}
        <div className="min-w-[200px] flex-1">
          <div className="section-label">Attempt</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <StatusBadge status={session.status} />
            {session.a1_auto_reason && <Badge tone="outline" icon="alert">A1 · {AUTO_LABEL[session.a1_auto_reason]}</Badge>}
            {session.a2_auto_reason && <Badge tone="outline" icon="alert">A2 · {AUTO_LABEL[session.a2_auto_reason]}</Badge>}
          </div>
          <div className="mt-2 text-[13px] text-neutral-500">
            Started {fmtDateTime(session.a1_started_at)}{session.a2_submitted_at && ` · Finished ${fmtDateTime(session.a2_submitted_at)}`}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-6 text-right">
          <div>
            <div className="section-label">Score</div>
            <div className="mt-1 font-mono text-3xl font-semibold tabular-nums">{totalScore}<span className="text-base text-neutral-400">/{totalPoints}</span></div>
          </div>
          <div>
            <div className="section-label" title="0 = no concerns, 100 = highest risk">Risk score</div>
            <div className="mt-1 font-mono text-3xl font-semibold tabular-nums">{summary.riskScore}<span className="text-base text-neutral-400">/100</span></div>
            <div className="mt-1"><VerdictBadge verdict={summary.verdict} /></div>
          </div>
        </div>
      </section>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'overview', label: 'Overview' },
          { value: 'incidents', label: 'Incidents', count: data.events.length },
          { value: 'screen', label: 'Screen captures', count: data.screens.length },
          { value: 'answers', label: 'Answers', count: sections.reduce((s, x) => s + x.questions.length, 0) },
        ]}
      />

      <div className="mt-6 space-y-6">
        {tab === 'overview' && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Serious incidents" value={data.events.filter((e) => e.severity === 'high').length} hint={exam.max_violations ? `auto-submit at ${exam.max_violations} per assessment` : 'auto-submit off'} icon="alert" />
              <Stat label="Face visible" value={facePct(1)} hint={`Assessment 2: ${facePct(2)}`} icon="user" />
              <Stat label="Most people in frame" value={Math.max(metric(1, 'maxPeople'), metric(2, 'maxPeople')) || '—'} icon="users" />
              <Stat label="Identity checks" value={metric(1, 'identityChecks') + metric(2, 'identityChecks')} hint={`${metric(1, 'identityMismatches') + metric(2, 'identityMismatches')} did not match`} icon="shield" />
            </div>

            <section className="card">
              <div className="card-header"><h2 className="card-title">Summary</h2><span className="text-xs text-neutral-500">Generated from recorded data by fixed rules</span></div>
              <div className="card-body">
                <p className="text-[15px] leading-relaxed text-neutral-900">{summary.overview}</p>
                <div className="mt-5 grid gap-4 md:grid-cols-2">
                  {summary.assessments.map((a) => (
                    <div key={a.assessment} className="rounded-md border border-neutral-200 p-4">
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="font-semibold text-neutral-950">Assessment {a.assessment}</h3>
                        {a.verdict && <VerdictBadge verdict={a.verdict} score={a.riskScore} />}
                      </div>
                      <ul className="space-y-1.5 text-[13px] leading-relaxed text-neutral-700">
                        {a.lines.map((l, i) => <li key={i} className="flex gap-2"><span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-neutral-400" />{l}</li>)}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
              <section className="card overflow-hidden">
                <div className="card-header"><h2 className="card-title">Incidents by category</h2></div>
                <table className="table">
                  <thead><tr><th>Category</th><th className="text-right">A1</th><th className="text-right">A2</th></tr></thead>
                  <tbody>
                    {(Object.keys(CATEGORIES) as Category[]).map((c) => {
                      const a1 = summary.assessments[0]?.byCategory?.[c] ?? 0;
                      const a2 = summary.assessments[1]?.byCategory?.[c] ?? 0;
                      return (
                        <tr key={c}>
                          <td>{CATEGORIES[c]}</td>
                          <td className={`text-right tabular-nums ${a1 ? 'font-semibold' : 'text-neutral-400'}`}>{a1}</td>
                          <td className={`text-right tabular-nums ${a2 ? 'font-semibold' : 'text-neutral-400'}`}>{a2}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>

              <section className="card">
                <div className="card-header"><h2 className="card-title">Key evidence</h2><span className="text-xs text-neutral-500">Most serious incidents</span></div>
                {highlights.length === 0 ? <Empty icon="camera" title="No evidence snapshots">Snapshots are captured automatically when incidents occur.</Empty> : (
                  <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
                    {highlights.map((e) => (
                      <button key={e.id} className="overflow-hidden rounded-md border border-neutral-200 text-left hover:border-neutral-950" onClick={() => setZoom(e)}>
                        <img src={fileUrl(e.snapshot)} alt={eventLabel(e.type)} className="aspect-[4/3] w-full object-cover" />
                        <div className="px-2.5 py-2">
                          <div className="truncate text-[13px] font-medium">{eventLabel(e.type)}</div>
                          <div className="text-xs text-neutral-500">A{e.assessment} · {fmtClock(e.started_at)}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </>
        )}

        {tab === 'incidents' && (
          <section className="card overflow-hidden">
            <div className="card-header">
              <div className="flex flex-wrap items-center gap-2">
                <select className="input h-8 w-auto text-[13px]" value={filter.assessment} onChange={(e) => setFilter({ ...filter, assessment: Number(e.target.value) as 0 | 1 | 2 })} aria-label="Assessment">
                  <option value={0}>Both assessments</option><option value={1}>Assessment 1</option><option value={2}>Assessment 2</option>
                </select>
                <select className="input h-8 w-auto text-[13px]" value={filter.category} onChange={(e) => setFilter({ ...filter, category: e.target.value as Category | 'all' })} aria-label="Category">
                  <option value="all">All categories</option>
                  {(Object.keys(CATEGORIES) as Category[]).map((c) => <option key={c} value={c}>{CATEGORIES[c]}</option>)}
                </select>
                <label className="flex items-center gap-2 text-[13px] text-neutral-700">
                  <input type="checkbox" className="h-4 w-4 accent-neutral-950" checked={filter.serious} onChange={(e) => setFilter({ ...filter, serious: e.target.checked })} />
                  Serious only
                </label>
              </div>
              <span className="text-[13px] text-neutral-500">{events.length} shown</span>
            </div>
            {events.length === 0 ? <Empty icon="shield" title="No incidents match">Adjust the filters to see more.</Empty> : (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Evidence</th><th>Incident</th><th>Severity</th><th>Time</th><th className="text-right">Duration</th><th className="text-right">Confidence</th></tr></thead>
                  <tbody>
                    {events.map((e) => (
                      <tr key={e.id}>
                        <td className="w-28">
                          {e.snapshot
                            ? <button onClick={() => setZoom(e)} aria-label="Enlarge snapshot"><img src={fileUrl(e.snapshot)} alt="" className="h-14 w-20 rounded border border-neutral-200 object-cover hover:border-neutral-950" /></button>
                            : <div className="h-14 w-20 rounded border border-neutral-200 bg-neutral-50" />}
                        </td>
                        <td className="min-w-[260px]">
                          <div className="font-medium text-neutral-950">{eventLabel(e.type)}</div>
                          <div className="text-[13px] text-neutral-600">{e.message}</div>
                          <div className="text-xs text-neutral-400">{CATEGORIES[e.category]}</div>
                        </td>
                        <td><SeverityBadge severity={e.severity} /></td>
                        <td className="whitespace-nowrap text-neutral-700">A{e.assessment} · {fmtClock(e.started_at)}</td>
                        <td className="whitespace-nowrap text-right tabular-nums text-neutral-700">{e.ended_at && e.ended_at > e.started_at ? fmtDuration(e.ended_at - e.started_at) : '—'}</td>
                        <td className="text-right tabular-nums text-neutral-700">{e.confidence != null ? `${Math.round(e.confidence * 100)}%` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {tab === 'screen' && (
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Screen captures</h2>
              <span className="text-xs text-neutral-500">One a minute, and whenever focus left the exam</span>
            </div>
            {data.screens.length === 0 ? (
              <Empty icon="monitor" title="No screen captures">
                {data.exam.require_screen_share ? 'Captures appear here once the candidate starts an assessment.' : 'Screen sharing is not required for this exam.'}
              </Empty>
            ) : (
              <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-3 xl:grid-cols-4">
                {data.screens.map((c) => (
                  <button key={c.id} className="overflow-hidden rounded-md border border-neutral-200 text-left hover:border-neutral-950" onClick={() => setScreenZoom(c)}>
                    <img src={fileUrl(c.path)} alt={`Screen at ${fmtClock(c.taken_at)}`} loading="lazy" className="aspect-video w-full bg-neutral-100 object-cover object-top" />
                    <div className="px-2.5 py-2">
                      <div className={`truncate text-[13px] ${c.reason === 'focus_lost' ? 'font-semibold text-neutral-950' : 'font-medium'}`}>{SCREEN_REASON[c.reason]}</div>
                      <div className="text-xs text-neutral-500">A{c.assessment} · {fmtClock(c.taken_at)}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'answers' && sections.map((s) => {
          const n = s.position as 1 | 2;
          const auto = session[`a${n}_auto_reason`];
          return (
            <section key={s.id} className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">{s.title}</h2>
                  <div className="mt-0.5 text-xs text-neutral-500">
                    Started {fmtDateTime(session[`a${n}_started_at`])} · Submitted {fmtDateTime(session[`a${n}_submitted_at`])}
                    {auto && ` · ${AUTO_LABEL[auto]}`}
                  </div>
                </div>
                <div className="font-mono text-lg font-semibold tabular-nums">{s.scored_points}/{s.total_points}</div>
              </div>
              <div className="divide-y divide-neutral-100">
                <TimeTable questions={s.questions} />
                {s.questions.map((q, i) => <AnswerBlock key={q.id} q={q} index={i} onSaved={load} />)}
              </div>
            </section>
          );
        })}
      </div>

      <Modal open={!!screenZoom} onClose={() => setScreenZoom(null)} title={screenZoom ? SCREEN_REASON[screenZoom.reason] : ''} description={screenZoom ? `Assessment ${screenZoom.assessment} · ${fmtDateTime(screenZoom.taken_at)}` : undefined} size="lg">
        {screenZoom && <img src={fileUrl(screenZoom.path)} alt="" className="w-full rounded-md border border-neutral-200" />}
      </Modal>

      <Modal open={!!zoom} onClose={() => setZoom(null)} title={zoom ? eventLabel(zoom.type) : ''} description={zoom ? `Assessment ${zoom.assessment} · ${fmtDateTime(zoom.started_at)}` : undefined} size="lg">
        {zoom && (
          <div className="space-y-3">
            <img src={fileUrl(zoom.snapshot)} alt="" className="w-full rounded-md border border-neutral-200" />
            <p className="text-sm text-neutral-800">{zoom.message}</p>
            <div className="flex flex-wrap gap-2 text-[13px] text-neutral-500">
              <SeverityBadge severity={zoom.severity} />
              {zoom.ended_at && zoom.ended_at > zoom.started_at && <span>Lasted {fmtDuration(zoom.ended_at - zoom.started_at)}</span>}
              {zoom.confidence != null && <span>· {Math.round(zoom.confidence * 100)}% confidence</span>}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
