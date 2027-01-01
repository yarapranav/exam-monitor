import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, fileUrl } from '../../api';
import Icon from '../../components/Icon';
import { Empty, PageHeader, Segmented, SeverityBadge, Stat, VerdictBadge, useNow } from '../../components/ui';
import { fmtClock, fmtCountdown } from '../../lib/format';
import { eventLabel } from '../../proctoring/eventTypes';
import type { AdminSessionRow, LiveEntry, LiveState, ProctorEventRow } from '../../types';

const STALE_MS = 10_000;

function Signal({ label, value, alert }: { label: string; value: string; alert: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 py-1 text-[13px]">
      <span className="text-neutral-500">{label}</span>
      <span className={alert ? 'rounded bg-neutral-950 px-1.5 py-px font-medium text-white' : 'font-medium text-neutral-900'}>{value}</span>
    </div>
  );
}

const cap = (s: string | null | undefined) => (s ? s[0].toUpperCase() + s.slice(1) : '—');

function LiveCard({ row, entry, now }: { row: AdminSessionRow; entry?: LiveEntry; now: number }) {
  const navigate = useNavigate();
  const live: Partial<LiveState> | undefined = entry?.live;
  const stale = !entry?.at || now - entry.at > STALE_MS;
  const deadline = row.status === 'a1' ? row.a1_deadline : row.a2_deadline;
  const people = live?.peopleCount ?? 0;
  const alerts = live?.active ?? [];
  const objects = live?.objects ?? [];

  return (
    <article className={`card overflow-hidden ${alerts.length && !stale ? 'border-neutral-950' : ''}`}>
      <div className="relative aspect-video bg-neutral-900">
        {entry?.thumb && <img src={entry.thumb} alt={`Live view of ${row.candidate}`} className={`h-full w-full object-cover ${stale ? 'opacity-30 grayscale' : ''}`} />}
        {stale && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-neutral-300">
            <Icon name="camera" className="h-5 w-5" />
            <span className="text-xs font-medium">No signal</span>
          </div>
        )}
        <div className="absolute left-2 top-2 flex items-center gap-1.5 rounded bg-neutral-950/85 px-2 py-1 text-xs font-medium text-white">
          <span className="font-semibold">A{row.status === 'a1' ? 1 : 2}</span>
          <span className="text-neutral-400">·</span>
          <Icon name="clock" className="h-3.5 w-3.5" />
          <span className="font-mono tabular-nums">{deadline ? fmtCountdown(deadline - now) : '—'}</span>
        </div>
        <div className={`absolute right-2 top-2 rounded px-2 py-1 text-center ${people === 1 || stale ? 'bg-white text-neutral-950' : 'bg-neutral-950 text-white outline outline-2 outline-white'}`}>
          <div className="text-lg font-bold leading-none tabular-nums">{stale ? '–' : people}</div>
          <div className="text-[9px] font-semibold uppercase tracking-wide">in frame</div>
        </div>
      </div>

      <div className="p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate font-semibold text-neutral-950">{row.candidate}</div>
            <div className="truncate text-xs text-neutral-500">{row.exam_title}</div>
          </div>
          <VerdictBadge verdict={row.verdict} score={row.risk_score} />
        </div>

        {live && !stale ? (
          <div className="mt-3 grid grid-cols-2 gap-x-5 border-t border-neutral-100 pt-2">
            <Signal label="Face" value={live.faceVisible ? 'Visible' : 'Not visible'} alert={!live.faceVisible} />
            <Signal label="Identity" value={live.identity === 'match' ? 'Verified' : live.identity === 'mismatch' ? 'Mismatch' : 'Checking'} alert={live.identity === 'mismatch'} />
            <Signal label="Head" value={cap(live.head)} alert={!!live.head && live.head !== 'center' && live.head !== 'down'} />
            <Signal label="Gaze" value={cap(live.gaze)} alert={!!live.gaze && live.gaze !== 'center' && live.gaze !== 'down'} />
            <Signal label="Audio" value={live.voice ? 'Voice' : 'Quiet'} alert={!!live.voice} />
            <Signal label="Objects" value={objects.length ? objects.map(cap).join(', ') : 'None'} alert={objects.length > 0} />
            <Signal label="Fullscreen" value={live.fullscreen ? 'Yes' : 'No'} alert={!live.fullscreen} />
            <Signal label="Exam tab" value={live.tabVisible ? 'Active' : 'Hidden'} alert={!live.tabVisible} />
            {live.screenShared != null && <Signal label="Screen" value={live.screenShared ? 'Shared' : 'Not shared'} alert={!live.screenShared} />}
          </div>
        ) : (
          <p className="mt-3 border-t border-neutral-100 pt-3 text-[13px] text-neutral-500">Waiting for the candidate’s device…</p>
        )}

        {alerts.length > 0 && !stale && (
          <div className="mt-3 rounded-md bg-neutral-950 px-3 py-2 text-white">
            <div className="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wide"><Icon name="alert" className="h-3.5 w-3.5" /> Active now</div>
            <div className="mt-0.5 text-[13px] text-neutral-200">{alerts.map(eventLabel).join(' · ')}</div>
          </div>
        )}

        <div className="mt-3 flex items-center justify-between border-t border-neutral-100 pt-3 text-[13px]">
          <span className="text-neutral-500">{row.event_count} incidents · {row.high_count} serious</span>
          <button className="btn-secondary btn-sm" onClick={() => navigate(`/admin/results/${row.id}`)}>View report</button>
        </div>
      </div>
    </article>
  );
}

export default function LiveDashboard() {
  const [rows, setRows] = useState<AdminSessionRow[]>([]);
  const [live, setLive] = useState<Record<number, LiveEntry>>({});
  const [feed, setFeed] = useState<ProctorEventRow[]>([]);
  const [feedFilter, setFeedFilter] = useState<'all' | 'high'>('all');
  const [connected, setConnected] = useState(false);
  const now = useNow(1000);
  const refetchTimer = useRef(0);

  const load = useCallback(() => {
    api.get<AdminSessionRow[]>('/admin/sessions').then(setRows).catch(() => {});
  }, []);

  const scheduleLoad = useCallback(() => {
    window.clearTimeout(refetchTimer.current);
    refetchTimer.current = window.setTimeout(load, 400);
  }, [load]);

  useEffect(() => {
    load();
    const es = new EventSource('/api/admin/live');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('snapshot', (e) => {
      const snap = JSON.parse((e as MessageEvent).data) as Record<string, LiveEntry>;
      setLive(Object.fromEntries(Object.entries(snap).map(([k, v]) => [Number(k), v])));
    });
    es.addEventListener('live', (e) => {
      const { sessionId, cleared, ...entry } = JSON.parse((e as MessageEvent).data);
      setLive((prev) => {
        const next = { ...prev };
        if (cleared) delete next[sessionId];
        else next[sessionId] = entry;
        return next;
      });
    });
    es.addEventListener('event', (e) => {
      const ev = JSON.parse((e as MessageEvent).data) as ProctorEventRow;
      setFeed((f) => [ev, ...f].slice(0, 80));
      scheduleLoad();
    });
    es.addEventListener('event_end', (e) => {
      const { id, ended_at } = JSON.parse((e as MessageEvent).data);
      setFeed((f) => f.map((x) => (x.id === id ? { ...x, ended_at } : x)));
    });
    es.addEventListener('session', scheduleLoad);
    const poll = window.setInterval(load, 30_000);
    return () => {
      es.close();
      window.clearInterval(poll);
      window.clearTimeout(refetchTimer.current);
    };
  }, [load, scheduleLoad]);

  const active = useMemo(() => {
    const list = rows.filter((r) => r.status === 'a1' || r.status === 'a2');
    // Sessions that need attention first.
    const weight = (r: AdminSessionRow) => (live[r.id]?.live?.active?.length ?? 0) * 100 + r.high_count;
    return list.sort((a, b) => weight(b) - weight(a));
  }, [rows, live]);
  const onBreak = rows.filter((r) => r.status === 'break');
  const needsAttention = active.filter((r) => (live[r.id]?.live?.active?.length ?? 0) > 0).length;
  const inFrameTotal = active.reduce((s, r) => s + (live[r.id]?.live?.peopleCount ?? 0), 0);
  const shownFeed = feedFilter === 'high' ? feed.filter((e) => e.severity === 'high') : feed;

  const endBreak = async (id: number) => {
    await api.post(`/admin/sessions/${id}/skip-break`).catch(() => {});
    load();
  };

  return (
    <div>
      <PageHeader
        title="Live monitor"
        description={
          <span className="inline-flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${connected ? 'bg-neutral-950' : 'border border-neutral-400'}`} />
            {connected ? 'Connected — updates arrive in real time' : 'Connecting to live updates…'}
          </span>
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="In assessment" value={active.length} icon="monitor" />
        <Stat label="Need attention" value={needsAttention} icon="alert" hint="active alerts now" />
        <Stat label="People in frame" value={inFrameTotal} icon="users" hint={active.length ? `across ${active.length} session${active.length === 1 ? '' : 's'}` : undefined} />
        <Stat label="On break" value={onBreak.length} icon="coffee" hint="not monitored" />
        <Stat label="Completed" value={rows.filter((r) => r.status === 'completed').length} icon="check" />
        <Stat label="Flagged" value={rows.filter((r) => r.verdict === 'Flagged').length} icon="flag" />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Live sessions</h2>
              <span className="text-[13px] text-neutral-500">Sorted by alerts</span>
            </div>
            {active.length === 0
              ? <Empty icon="monitor" title="No candidates in an assessment">Sessions appear here as soon as a candidate starts an assessment.</Empty>
              : <div className="grid gap-4 p-4 md:grid-cols-2 2xl:grid-cols-3">{active.map((r) => <LiveCard key={r.id} row={r} entry={live[r.id]} now={now} />)}</div>}
          </section>

          {onBreak.length > 0 && (
            <section className="card overflow-hidden">
              <div className="card-header"><h2 className="card-title">On break</h2><span className="text-[13px] text-neutral-500">Monitoring paused</span></div>
              <table className="table">
                <thead><tr><th>Candidate</th><th>Exam</th><th>Assessment 2 unlocks in</th><th /></tr></thead>
                <tbody>
                  {onBreak.map((r) => (
                    <tr key={r.id}>
                      <td className="font-medium">{r.candidate}</td>
                      <td className="text-neutral-600">{r.exam_title}</td>
                      <td className="font-mono tabular-nums">{fmtCountdown((r.break_ends_at ?? 0) - now)}</td>
                      <td className="text-right"><button className="btn-secondary btn-sm" onClick={() => endBreak(r.id)}>End break now</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>

        <section className="card flex max-h-[calc(100vh-8rem)] flex-col xl:sticky xl:top-8">
          <div className="card-header">
            <h2 className="card-title">Incident feed</h2>
            <Segmented value={feedFilter} onChange={setFeedFilter} options={[{ value: 'all', label: 'All' }, { value: 'high', label: 'Serious' }]} />
          </div>
          {shownFeed.length === 0
            ? <Empty icon="shield" title="No incidents yet">New incidents appear here the moment they are detected.</Empty>
            : (
              <ul className="flex-1 divide-y divide-neutral-100 overflow-y-auto">
                {shownFeed.map((e) => (
                  <li key={e.id}>
                    <Link to={`/admin/results/${e.session_id}`} className="flex gap-3 px-4 py-3 hover:bg-neutral-50">
                      {e.snapshot
                        ? <img src={fileUrl(e.snapshot)} alt="" className="h-12 w-16 shrink-0 rounded border border-neutral-200 object-cover" />
                        : <div className="h-12 w-16 shrink-0 rounded border border-neutral-200 bg-neutral-100" />}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium text-neutral-950">{eventLabel(e.type)}</span>
                          <SeverityBadge severity={e.severity} />
                        </div>
                        <div className="mt-0.5 truncate text-xs text-neutral-500">{e.candidate} · A{e.assessment} · {fmtClock(e.started_at)} · {e.ended_at ? 'resolved' : 'ongoing'}</div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>
    </div>
  );
}
