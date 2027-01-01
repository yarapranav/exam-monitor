import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api';
import { LANGUAGE_LABEL } from '../../components/CodeEditor';
import Icon from '../../components/Icon';
import RichText from '../../components/RichText';
import { Alert, Badge, Empty, Field, Modal, PageHeader, PageLoading } from '../../components/ui';
import type { AdminAssessment, AdminExam, AdminQuestion } from '../../types';
import QuestionForm, { type QuestionDraft } from './QuestionForm';
import { plural } from '../../lib/format';

type Editing = { assessmentId: number; type: 'mcq' | 'coding'; question?: AdminQuestion } | null;

function AssessmentSection({ a, onChanged, onEdit }: { a: AdminAssessment; onChanged: () => void; onEdit: (e: Editing) => void }) {
  const [title, setTitle] = useState(a.title);
  const [duration, setDuration] = useState(a.duration_minutes);
  const dirty = title !== a.title || duration !== a.duration_minutes;
  const questions = a.questions ?? [];
  const total = questions.reduce((s, q) => s + q.points, 0);

  const save = async () => {
    await api.put(`/admin/assessments/${a.id}`, { title, duration_minutes: duration });
    onChanged();
  };
  const remove = async (q: AdminQuestion) => {
    if (!confirm('Delete this question? This cannot be undone.')) return;
    await api.del(`/admin/questions/${q.id}`);
    onChanged();
  };

  return (
    <section className="card">
      <div className="flex flex-wrap items-end gap-3 border-b border-neutral-200 px-5 py-4">
        <div className="flex h-9 items-center"><Badge tone="solid">Assessment {a.position}</Badge></div>
        <div className="min-w-[220px] flex-1">
          <label className="label" htmlFor={`a-title-${a.id}`}>Title</label>
          <input id={`a-title-${a.id}`} className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="w-36">
          <label className="label" htmlFor={`a-dur-${a.id}`}>Duration (min)</label>
          <input id={`a-dur-${a.id}`} className="input" type="number" min={1} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
        </div>
        <button className="btn-secondary" disabled={!dirty} onClick={save}><Icon name="save" /> Save</button>
      </div>

      {questions.length === 0 ? (
        <Empty icon="list" title="No questions yet">Add multiple-choice or coding questions to this assessment.</Empty>
      ) : (
        <ol className="divide-y divide-neutral-100">
          {questions.map((q, i) => (
            <li key={q.id} className="flex gap-4 px-5 py-4">
              <span className="w-6 shrink-0 pt-0.5 text-right text-sm font-semibold tabular-nums text-neutral-400">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <Badge tone="outline" icon={q.type === 'mcq' ? 'list' : 'code'}>{q.type === 'mcq' ? 'Multiple choice' : 'Coding'}</Badge>
                  {q.type === 'coding' && (
                    <span className="text-xs text-neutral-500">
                      {LANGUAGE_LABEL[q.language ?? 'javascript']} · {q.test_cases.length} tests ({q.test_cases.filter((t) => t.hidden).length} hidden)
                      {q.language !== 'javascript' && ' · manual grading'}
                    </span>
                  )}
                  <span className="text-xs text-neutral-500">{q.points} pt{q.points === 1 ? '' : 's'}</span>
                </div>
                <RichText text={q.prompt} className="text-sm text-neutral-900" />
                {q.type === 'mcq' && (
                  <ol className="mt-2 grid gap-1 text-[13px] sm:grid-cols-2">
                    {q.options.map((o, j) => (
                      <li key={j} className={`flex items-center gap-2 rounded px-2 py-1 ${j === q.correct_index ? 'bg-neutral-950 text-white' : 'bg-neutral-50 text-neutral-700'}`}>
                        <span className="font-semibold">{String.fromCharCode(65 + j)}</span> {o}
                        {j === q.correct_index && <Icon name="check" className="ml-auto h-3.5 w-3.5" strokeWidth={2.5} />}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
              <div className="flex shrink-0 items-start gap-1">
                <button className="btn-ghost btn-icon" title="Edit question" aria-label="Edit question" onClick={() => onEdit({ assessmentId: a.id, type: q.type, question: q })}><Icon name="pencil" /></button>
                <button className="btn-ghost btn-icon" title="Delete question" aria-label="Delete question" onClick={() => remove(q)}><Icon name="trash" /></button>
              </div>
            </li>
          ))}
        </ol>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 bg-neutral-50 px-5 py-3">
        <span className="text-[13px] text-neutral-600">{plural(questions.length, 'question')} · {plural(total, 'point')} · {plural(a.duration_minutes, 'minute')}</span>
        <div className="flex gap-2">
          <button className="btn-secondary btn-sm" onClick={() => onEdit({ assessmentId: a.id, type: 'mcq' })}><Icon name="plus" /> Multiple choice</button>
          <button className="btn-secondary btn-sm" onClick={() => onEdit({ assessmentId: a.id, type: 'coding' })}><Icon name="plus" /> Coding</button>
        </div>
      </div>
    </section>
  );
}

export default function ExamEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [exam, setExam] = useState<AdminExam | null>(null);
  const [form, setForm] = useState({ title: '', description: '', break_minutes: 45, max_violations: 5, require_screen_share: true });
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const load = useCallback(() => {
    api.get<AdminExam>(`/admin/exams/${id}`).then((e) => {
      setExam(e);
      setForm({ title: e.title, description: e.description, break_minutes: e.break_minutes, max_violations: e.max_violations, require_screen_share: !!e.require_screen_share });
    }).catch((e) => setError(e.message));
  }, [id]);

  useEffect(load, [load]);

  if (!exam) return error ? <Alert>{error}</Alert> : <PageLoading />;

  const dirty = form.title !== exam.title || form.description !== exam.description || form.break_minutes !== exam.break_minutes
    || form.max_violations !== exam.max_violations || form.require_screen_share !== !!exam.require_screen_share;

  const saveExam = async () => {
    await api.put(`/admin/exams/${id}`, form);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2500);
    load();
  };

  const deleteExam = async () => {
    if (!confirm(`Delete "${exam.title}" and all of its results? This cannot be undone.`)) return;
    await api.del(`/admin/exams/${id}`);
    navigate('/admin/exams');
  };

  const saveQuestion = async (draft: QuestionDraft) => {
    if (!editing) return;
    if (editing.question) await api.put(`/admin/questions/${editing.question.id}`, draft);
    else await api.post(`/admin/assessments/${editing.assessmentId}/questions`, draft);
    setEditing(null);
    load();
  };

  const totalQuestions = exam.assessments.reduce((s, a) => s + (a.questions?.length ?? 0), 0);
  const emptyParts = exam.assessments.filter((a) => !a.questions?.length).map((a) => a.title);

  return (
    <div>
      <PageHeader title={exam.title} description={`${plural(totalQuestions, 'question')} across two assessments · ${exam.break_minutes}-minute break`} back={{ to: '/admin/exams', label: 'Exams' }} />

      {emptyParts.length > 0 && (
        <div className="mb-6">
          <Alert tone="warning" title="Not ready for candidates">
            {emptyParts.join(' and ')} {emptyParts.length === 1 ? 'has' : 'have'} no questions. Candidates cannot start this exam until both assessments have at least one question.
          </Alert>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          {exam.assessments.map((a, i) => (
            <div key={a.id} className="space-y-4">
              {i === 1 && (
                <div className="flex items-center gap-3 px-1 text-[13px] text-neutral-500">
                  <span className="h-px flex-1 border-t border-dashed border-neutral-300" />
                  <Icon name="coffee" className="h-4 w-4" /> {exam.break_minutes}-minute break · camera off, not monitored
                  <span className="h-px flex-1 border-t border-dashed border-neutral-300" />
                </div>
              )}
              <AssessmentSection key={`${a.id}-${a.title}-${a.duration_minutes}`} a={a} onChanged={load} onEdit={setEditing} />
            </div>
          ))}
        </div>

        <aside className="space-y-4 xl:sticky xl:top-8 xl:self-start">
          <section className="card">
            <div className="card-header"><h2 className="card-title">Exam settings</h2></div>
            <div className="card-body space-y-4">
              <Field label="Title" htmlFor="ex-title">
                <input id="ex-title" className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </Field>
              <Field label="Description" htmlFor="ex-desc" hint="Shown to candidates before they start.">
                <textarea id="ex-desc" className="input" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </Field>
              <Field label="Break between assessments" htmlFor="ex-break" hint="Minutes. The camera is off and nothing is monitored.">
                <input id="ex-break" className="input" type="number" min={0} value={form.break_minutes} onChange={(e) => setForm({ ...form, break_minutes: Number(e.target.value) })} />
              </Field>
              <Field label="Auto-submit after violations" htmlFor="ex-viol" hint="Serious incidents (phone, another person, tab switch, …) per assessment before it is submitted automatically. 0 turns this off.">
                <input id="ex-viol" className="input" type="number" min={0} value={form.max_violations} onChange={(e) => setForm({ ...form, max_violations: Number(e.target.value) })} />
              </Field>
              <div className="flex items-start gap-3">
                <input id="ex-screen" name="require_screen_share" type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-neutral-950" checked={form.require_screen_share} onChange={(e) => setForm({ ...form, require_screen_share: e.target.checked })} />
                <label htmlFor="ex-screen" className="text-sm text-neutral-800">
                  <span className="font-medium text-neutral-950">Require screen sharing</span>
                  <span className="mt-0.5 block text-[13px] text-neutral-500">Candidates share their entire screen during each assessment. Screenshots are kept in the report, and stopping the share counts as a violation.</span>
                </label>
              </div>
            </div>
            <div className="flex items-center justify-end gap-3 border-t border-neutral-200 bg-neutral-50 px-5 py-3">
              {saved && <span className="inline-flex items-center gap-1 text-[13px] text-neutral-600"><Icon name="check" className="h-3.5 w-3.5" /> Saved</span>}
              <button className="btn-primary" disabled={!dirty} onClick={saveExam}>Save settings</button>
            </div>
          </section>

          <section className="card">
            <div className="card-header"><h2 className="card-title">Delete exam</h2></div>
            <div className="card-body">
              <p className="text-[13px] text-neutral-600">Permanently removes this exam, its questions and every candidate result.</p>
              <button className="btn-danger btn-sm mt-3" onClick={deleteExam}><Icon name="trash" /> Delete exam</button>
            </div>
          </section>
        </aside>
      </div>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={`${editing?.question ? 'Edit' : 'Add'} ${editing?.type === 'coding' ? 'coding' : 'multiple-choice'} question`}
        size="lg"
      >
        {editing && (
          <QuestionForm
            key={editing.question?.id ?? `new-${editing.type}`}
            initial={editing.question}
            type={editing.type}
            onSave={saveQuestion}
            onCancel={() => setEditing(null)}
          />
        )}
      </Modal>
    </div>
  );
}
