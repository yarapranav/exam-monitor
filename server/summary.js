import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const EVENT_TYPES = JSON.parse(readFileSync(join(here, '..', 'shared', 'eventTypes.json'), 'utf8'));

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 };

// Any one of these is serious enough to flag the attempt regardless of score.
const AUTO_FLAG = new Set(['identity_mismatch', 'phone_detected', 'multiple_people', 'virtual_camera']);

export const fmtDuration = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
};

const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : null);
const eventDuration = (e) => (e.ended_at ? Math.max(0, e.ended_at - e.started_at) : 0);

// A long-lasting incident counts for more than a blip: up to 2x the base weight.
const eventScore = (e) => {
  const w = EVENT_TYPES.types[e.type]?.weight ?? 5;
  return w * (1 + Math.min(eventDuration(e) / 60000, 1));
};

export function riskScore(events) {
  return Math.min(100, Math.round(events.reduce((sum, e) => sum + eventScore(e), 0)));
}

export function verdictFor(score, events) {
  if (score >= 50 || events.some((e) => AUTO_FLAG.has(e.type))) return 'Flagged';
  if (score >= 20) return 'Review';
  return 'Clean';
}

function groupByType(events) {
  const map = new Map();
  for (const e of events) {
    const g = map.get(e.type) || { type: e.type, count: 0, totalMs: 0, first: e.started_at, events: [] };
    g.count += 1;
    g.totalMs += eventDuration(e);
    g.first = Math.min(g.first, e.started_at);
    g.events.push(e);
    map.set(e.type, g);
  }
  return [...map.values()].sort(
    (a, b) =>
      SEVERITY_RANK[EVENT_TYPES.types[b.type]?.severity] - SEVERITY_RANK[EVENT_TYPES.types[a.type]?.severity] ||
      b.count - a.count,
  );
}

// Times are given relative to the assessment start, so they read the same in
// every time zone (exact local times are on each incident in the report).
function sentenceFor(g, started) {
  const label = EVENT_TYPES.types[g.type]?.label ?? g.type;
  const times = g.count === 1 ? 'once' : `${g.count} times`;
  const dur = g.totalMs >= 1000 ? `, ${fmtDuration(g.totalMs)} in total` : '';
  return `${label}: ${times} (first ${fmtDuration(g.first - started)} in${dur}).`;
}

function assessmentSummary(n, session, events, metrics, durationMinutes) {
  const started = session[`a${n}_started_at`];
  const submitted = session[`a${n}_submitted_at`];
  if (!started) return { assessment: n, status: 'not_started', lines: [`Assessment ${n} has not been started.`] };

  const lines = [];
  const m = metrics?.[n] || {};
  const used = submitted ? submitted - started : Date.now() - started;
  const auto = session[`a${n}_auto_reason`];
  lines.push(
    !submitted
      ? `Assessment ${n} is in progress (${fmtDuration(used)} elapsed).`
      : auto === 'violations'
        ? `Assessment ${n} was submitted automatically after ${fmtDuration(used)} because the serious-violation limit was reached.`
        : auto === 'time'
          ? `Assessment ${n} was submitted automatically when the ${durationMinutes}m time limit ran out.`
          : `Assessment ${n} was completed in ${fmtDuration(used)} of the ${durationMinutes}m allowed.`,
  );

  const facePct = pct(m.faceVisible || 0, m.samples || 0);
  if (facePct != null) {
    lines.push(
      `The candidate's face was visible for ${facePct}% of monitored time` +
        (m.maxPeople > 1 ? `; up to ${m.maxPeople} people were seen in the frame at once.` : '; no more than one person was seen in the frame.'),
    );
  }
  const awayPct = pct(m.lookingAway || 0, m.faceVisible || 0);
  if (awayPct != null && awayPct >= 10) lines.push(`Head or eyes were turned away from the screen ${awayPct}% of the time the face was visible.`);
  if (m.identityChecks) {
    lines.push(
      m.identityMismatches
        ? `${m.identityMismatches} of ${m.identityChecks} periodic identity checks did not match the enrolled photo.`
        : `All ${m.identityChecks} periodic identity checks matched the enrolled photo.`,
    );
  }

  const groups = groupByType(events);
  if (!groups.length) lines.push('No proctoring incidents were recorded.');
  else lines.push(...groups.map((g) => sentenceFor(g, started)));

  const score = riskScore(events);
  return {
    assessment: n,
    status: submitted ? 'completed' : 'in_progress',
    riskScore: score,
    verdict: verdictFor(score, events),
    lines,
    byCategory: Object.fromEntries(
      Object.keys(EVENT_TYPES.categories).map((c) => [c, events.filter((e) => e.category === c).length]),
    ),
  };
}

// Rule-based report: no external AI, every sentence is derived from recorded events and metrics.
export function buildSummary({ session, exam, assessments, events, metrics, candidateName }) {
  const per = [1, 2].map((n) => {
    const a = assessments.find((x) => x.position === n);
    return assessmentSummary(n, session, events.filter((e) => e.assessment === n), metrics, a?.duration_minutes ?? 0);
  });

  const score = riskScore(events);
  const hitLimit = [1, 2].some((n) => session[`a${n}_auto_reason`] === 'violations');
  const verdict = hitLimit ? 'Flagged' : verdictFor(score, events);
  const highlights = [...events]
    .sort(
      (a, b) =>
        SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || eventDuration(b) - eventDuration(a),
    )
    .slice(0, 6)
    .map((e) => e.id);

  const serious = groupByType(events.filter((e) => e.severity === 'high')).map(
    (g) => EVENT_TYPES.types[g.type]?.label.toLowerCase() ?? g.type,
  );

  let overview;
  if (!events.length) {
    overview = `${candidateName} sat "${exam.title}" with no proctoring incidents recorded. The attempt appears clean.`;
  } else if (verdict === 'Clean') {
    overview = `${candidateName} sat "${exam.title}" with ${events.length} minor incident(s) recorded. Nothing suggests misconduct.`;
  } else {
    overview =
      `${candidateName} sat "${exam.title}" with ${events.length} incident(s) recorded and a risk score of ${score}/100.` +
      (serious.length ? ` Serious signals: ${serious.join(', ')}.` : '') +
      ` Recommend reviewing the highlighted snapshots before releasing results.`;
  }

  return { riskScore: score, verdict, overview, assessments: per, highlights };
}
