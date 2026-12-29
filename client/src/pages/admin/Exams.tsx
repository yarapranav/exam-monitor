import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import Icon from '../../components/Icon';
import { Alert, Empty, Field, Modal, PageHeader, PageLoading, SearchInput } from '../../components/ui';
import { fmtDateTime } from '../../lib/format';
import type { AdminExam } from '../../types';

export default function Exams() {
  const navigate = useNavigate();
  const [exams, setExams] = useState<AdminExam[] | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', break_minutes: 45, max_violations: 5 });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get<AdminExam[]>('/admin/exams').then(setExams).catch((e) => setError(e.message));
  }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const { id } = await api.post<{ id: number }>('/admin/exams', form);
      navigate(`/admin/exams/${id}`);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  const shown = (exams ?? []).filter((e) => e.title.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div>
      <PageHeader
        title="Exams"
        description="Each exam has two monitored assessments separated by an unmonitored break."
        actions={<button className="btn-primary" onClick={() => setOpen(true)}><Icon name="plus" /> New exam</button>}
      />

      <div className="card overflow-hidden">
        <div className="card-header">
          <SearchInput value={query} onChange={setQuery} placeholder="Search exams" />
          <span className="text-[13px] text-neutral-500">{shown.length} exam{shown.length === 1 ? '' : 's'}</span>
        </div>
        {!exams && !error && <PageLoading />}
        {error && !open && <div className="p-4"><Alert>{error}</Alert></div>}
        {exams && shown.length === 0 && (
          <Empty icon="file" title={exams.length ? 'No exams match your search' : 'No exams yet'} action={!exams.length && <button className="btn-primary btn-sm" onClick={() => setOpen(true)}><Icon name="plus" /> New exam</button>}>
            {!exams.length && 'Create an exam, add questions to both assessments, then assign it to candidates.'}
          </Empty>
        )}
        {shown.length > 0 && (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr><th>Exam</th><th>Assessment 1</th><th>Break</th><th>Assessment 2</th><th>Auto-submit</th><th className="text-right">Assigned</th><th>Created</th><th /></tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const [a1, a2] = e.assessments;
                  return (
                    <tr key={e.id} className="row-link" onClick={() => navigate(`/admin/exams/${e.id}`)}>
                      <td className="max-w-xs">
                        <div className="font-medium text-neutral-950">{e.title}</div>
                        {e.description && <div className="truncate text-xs text-neutral-500">{e.description}</div>}
                      </td>
                      <td className="whitespace-nowrap text-neutral-700">{a1 ? `${a1.duration_minutes} min · ${a1.question_count} q` : '—'}</td>
                      <td className="whitespace-nowrap text-neutral-700">{e.break_minutes} min</td>
                      <td className="whitespace-nowrap text-neutral-700">{a2 ? `${a2.duration_minutes} min · ${a2.question_count} q` : '—'}</td>
                      <td className="whitespace-nowrap text-neutral-700">{e.max_violations ? `After ${e.max_violations} violations` : 'Off'}</td>
                      <td className="text-right tabular-nums">{e.assigned}</td>
                      <td className="whitespace-nowrap text-neutral-500">{fmtDateTime(e.created_at)}</td>
                      <td className="text-right"><Icon name="chevronRight" className="ml-auto h-4 w-4 text-neutral-400" /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New exam"
        description="Two assessments of 60 minutes are created; you can change them on the next screen."
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
            <button form="new-exam" className="btn-primary" disabled={saving}>{saving ? 'Creating…' : 'Create exam'}</button>
          </>
        }
      >
        <form id="new-exam" onSubmit={create} className="space-y-4">
          <Field label="Title" htmlFor="title">
            <input id="title" className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required autoFocus />
          </Field>
          <Field label="Description" htmlFor="desc" hint="Shown to candidates before they start.">
            <textarea id="desc" className="input" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Break between assessments" hint="Minutes, not monitored." htmlFor="break">
              <input id="break" className="input" type="number" min={0} value={form.break_minutes} onChange={(e) => setForm({ ...form, break_minutes: Number(e.target.value) })} />
            </Field>
            <Field label="Auto-submit after" hint="Serious violations per assessment. 0 = off." htmlFor="viol">
              <input id="viol" className="input" type="number" min={0} value={form.max_violations} onChange={(e) => setForm({ ...form, max_violations: Number(e.target.value) })} />
            </Field>
          </div>
          {error && <Alert>{error}</Alert>}
        </form>
      </Modal>
    </div>
  );
}
