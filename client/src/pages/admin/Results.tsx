import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import Icon from '../../components/Icon';
import { Badge, Empty, PageHeader, PageLoading, SearchInput, Segmented, StatusBadge, VerdictBadge } from '../../components/ui';
import { fmtDateTime } from '../../lib/format';
import type { AdminSessionRow, Verdict } from '../../types';

type Sort = 'risk' | 'recent' | 'name';

export default function Results() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<AdminSessionRow[] | null>(null);
  const [verdict, setVerdict] = useState<Verdict | 'all'>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('risk');

  const load = useCallback(() => { api.get<AdminSessionRow[]>('/admin/sessions').then(setRows).catch(() => setRows([])); }, []);
  useEffect(load, [load]);

  const act = async (e: MouseEvent, path: string, confirmText?: string) => {
    e.stopPropagation();
    if (confirmText && !confirm(confirmText)) return;
    await api.post(path).catch((err) => alert(err.message));
    load();
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (rows ?? []).filter(
      (r) => (verdict === 'all' || r.verdict === verdict) && (!q || `${r.candidate} ${r.email} ${r.exam_title}`.toLowerCase().includes(q)),
    );
    const cmp: Record<Sort, (a: AdminSessionRow, b: AdminSessionRow) => number> = {
      risk: (a, b) => b.risk_score - a.risk_score,
      recent: (a, b) => (b.a2_submitted_at ?? b.a1_started_at ?? 0) - (a.a2_submitted_at ?? a.a1_started_at ?? 0),
      name: (a, b) => a.candidate.localeCompare(b.candidate),
    };
    return list.sort(cmp[sort]);
  }, [rows, verdict, query, sort]);

  const count = (v: Verdict) => (rows ?? []).filter((r) => r.verdict === v).length;

  return (
    <div>
      <PageHeader title="Results" description="Scores, integrity verdicts and risk scores for every attempt. Click a row to open the full report." />

      <div className="card overflow-hidden">
        <div className="card-header">
          <div className="flex flex-wrap items-center gap-3">
            <SearchInput value={query} onChange={setQuery} placeholder="Search candidate or exam" />
            <Segmented
              value={verdict}
              onChange={setVerdict}
              options={[
                { value: 'all', label: `All ${rows?.length ?? ''}` },
                { value: 'Flagged', label: `Flagged ${count('Flagged')}` },
                { value: 'Review', label: `Review ${count('Review')}` },
                { value: 'Clean', label: `Clean ${count('Clean')}` },
              ]}
            />
          </div>
          <label className="flex items-center gap-2 text-[13px] text-neutral-600">
            Sort by
            <select className="input h-8 w-36 text-[13px]" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="risk">Highest risk</option>
              <option value="recent">Most recent</option>
              <option value="name">Candidate name</option>
            </select>
          </label>
        </div>

        {!rows && <PageLoading />}
        {rows && shown.length === 0 && <Empty icon="chart" title="No results to show">{rows.length ? 'Try a different search or filter.' : 'Results appear once candidates are assigned an exam.'}</Empty>}
        {shown.length > 0 && (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr><th>Candidate</th><th>Exam</th><th>Status</th><th className="text-right">Incidents</th><th title="Verdict and risk score (0 = no concerns, 100 = highest risk)">Verdict · risk</th><th>Submitted</th><th className="text-right">Actions</th></tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const auto = r.a1_auto_reason === 'violations' || r.a2_auto_reason === 'violations';
                  return (
                    <tr key={r.id} className="row-link" onClick={() => navigate(`/admin/results/${r.id}`)}>
                      <td><div className="font-medium text-neutral-950">{r.candidate}</div><div className="text-xs text-neutral-500">{r.email}</div></td>
                      <td className="text-neutral-700">{r.exam_title}</td>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge status={r.status} />
                          {auto && <Badge tone="outline" icon="alert">Auto-submitted</Badge>}
                        </div>
                      </td>
                      <td className="text-right tabular-nums">
                        {r.event_count}
                        {r.high_count > 0 && <span className="ml-1 text-xs text-neutral-500">({r.high_count} serious)</span>}
                      </td>
                      <td><VerdictBadge verdict={r.verdict} score={r.risk_score} /></td>
                      <td className="whitespace-nowrap text-neutral-500">{fmtDateTime(r.a2_submitted_at)}</td>
                      <td className="whitespace-nowrap text-right">
                        {r.status === 'break' && (
                          <button className="btn-ghost btn-sm" onClick={(e) => act(e, `/admin/sessions/${r.id}/skip-break`)}>End break</button>
                        )}
                        <button
                          className="btn-ghost btn-icon"
                          title="Reset attempt"
                          aria-label={`Reset ${r.candidate}'s attempt`}
                          onClick={(e) => act(e, `/admin/sessions/${r.id}/reset`, `Reset ${r.candidate}'s attempt? All answers, incidents and snapshots will be deleted.`)}
                        >
                          <Icon name="reset" />
                        </button>
                        <Icon name="chevronRight" className="ml-1 inline h-4 w-4 text-neutral-400" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
