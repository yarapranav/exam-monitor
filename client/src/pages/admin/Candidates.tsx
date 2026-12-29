import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import Icon from '../../components/Icon';
import { Alert, Empty, Field, Modal, PageHeader, PageLoading, SearchInput, StatusBadge } from '../../components/ui';
import type { AdminExam, SessionStatus } from '../../types';

interface CandidateRow {
  id: number;
  name: string;
  email: string;
  sessions: { id: number; exam_id: number; status: SessionStatus; title: string }[];
}

export default function Candidates() {
  const [rows, setRows] = useState<CandidateRow[] | null>(null);
  const [exams, setExams] = useState<AdminExam[]>([]);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [assigning, setAssigning] = useState<Record<number, string>>({});

  const load = useCallback(() => {
    api.get<CandidateRow[]>('/admin/candidates').then(setRows).catch((e) => setError(e.message));
    api.get<AdminExam[]>('/admin/exams').then(setExams).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post('/admin/candidates', form);
      setForm({ name: '', email: '', password: '' });
      setOpen(false);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const assign = async (userId: number) => {
    const examId = assigning[userId];
    if (!examId) return;
    await api.post(`/admin/exams/${examId}/assign`, { user_ids: [userId] });
    setAssigning((a) => ({ ...a, [userId]: '' }));
    load();
  };

  const remove = async (c: CandidateRow) => {
    if (!confirm(`Delete ${c.name} and all of their exam results? This cannot be undone.`)) return;
    await api.del(`/admin/candidates/${c.id}`);
    load();
  };

  const q = query.trim().toLowerCase();
  const shown = (rows ?? []).filter((c) => !q || c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q));

  return (
    <div>
      <PageHeader
        title="Candidates"
        description="Create candidate logins and assign exams. Candidates sign in with the email and password you set."
        actions={<button className="btn-primary" onClick={() => { setError(''); setOpen(true); }}><Icon name="plus" /> Add candidate</button>}
      />

      <div className="card overflow-hidden">
        <div className="card-header">
          <SearchInput value={query} onChange={setQuery} placeholder="Search by name or email" />
          <span className="text-[13px] text-neutral-500">{shown.length} candidate{shown.length === 1 ? '' : 's'}</span>
        </div>
        {!rows && !error && <PageLoading />}
        {error && !open && <div className="p-4"><Alert>{error}</Alert></div>}
        {rows && shown.length === 0 && (
          <Empty icon="users" title={rows.length ? 'No candidates match your search' : 'No candidates yet'}>
            {!rows.length && 'Add a candidate to give them a login, then assign an exam.'}
          </Empty>
        )}
        {shown.length > 0 && (
          <div className="overflow-x-auto">
            <table className="table">
              <thead><tr><th>Candidate</th><th>Assigned exams</th><th>Assign exam</th><th /></tr></thead>
              <tbody>
                {shown.map((c) => {
                  const available = exams.filter((e) => !c.sessions.some((s) => s.exam_id === e.id));
                  return (
                    <tr key={c.id} className="align-top">
                      <td>
                        <div className="flex items-center gap-3">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-xs font-semibold text-neutral-600">
                            {c.name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase()}
                          </span>
                          <div>
                            <div className="font-medium text-neutral-950">{c.name}</div>
                            <div className="text-xs text-neutral-500">{c.email}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        {c.sessions.length === 0 ? <span className="text-neutral-400">None</span> : (
                          <ul className="space-y-1.5">
                            {c.sessions.map((s) => (
                              <li key={s.id} className="flex items-center gap-2">
                                <Link to={`/admin/results/${s.id}`} className="hover:underline">{s.title}</Link>
                                <StatusBadge status={s.status} />
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td>
                        {available.length > 0 ? (
                          <div className="flex gap-2">
                            <select className="input h-8 w-56 text-[13px]" value={assigning[c.id] ?? ''} onChange={(e) => setAssigning({ ...assigning, [c.id]: e.target.value })} aria-label={`Exam to assign to ${c.name}`}>
                              <option value="">Select an exam…</option>
                              {available.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
                            </select>
                            <button className="btn-secondary btn-sm" disabled={!assigning[c.id]} onClick={() => assign(c.id)}>Assign</button>
                          </div>
                        ) : <span className="text-[13px] text-neutral-400">All exams assigned</span>}
                      </td>
                      <td className="text-right">
                        <button className="btn-ghost btn-icon" title="Delete candidate" aria-label={`Delete ${c.name}`} onClick={() => remove(c)}><Icon name="trash" /></button>
                      </td>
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
        title="Add candidate"
        description="Share these credentials with the candidate."
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
            <button form="new-candidate" className="btn-primary">Create candidate</button>
          </>
        }
      >
        <form id="new-candidate" onSubmit={create} className="space-y-4">
          <Field label="Full name" htmlFor="c-name"><input id="c-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus /></Field>
          <Field label="Email (used to sign in)" htmlFor="c-email"><input id="c-email" className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></Field>
          <Field label="Password" htmlFor="c-pass" hint="At least 6 characters."><input id="c-pass" className="input font-mono" type="text" minLength={6} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></Field>
          {error && <Alert>{error}</Alert>}
        </form>
      </Modal>
    </div>
  );
}
