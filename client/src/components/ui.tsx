import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Severity } from '../proctoring/eventTypes';
import type { SessionStatus, Verdict } from '../types';
import { STATUS_LABEL } from '../lib/format';
import Icon, { type IconName } from './Icon';

export function Logo({ inverted = false, subtitle }: { inverted?: boolean; subtitle?: string }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className={`inline-flex h-8 w-8 items-center justify-center rounded-md ${inverted ? 'bg-white text-neutral-950' : 'bg-neutral-950 text-white'}`}>
        <Icon name="shield" className="h-[18px] w-[18px]" strokeWidth={2} />
      </span>
      <span className="leading-tight">
        <span className={`block text-[15px] font-semibold tracking-tight ${inverted ? 'text-white' : 'text-neutral-950'}`}>Exam Monitor</span>
        {subtitle && <span className={`block text-2xs ${inverted ? 'text-neutral-400' : 'text-neutral-500'}`}>{subtitle}</span>}
      </span>
    </span>
  );
}

/** Static loading indicator — no animation by design. */
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-neutral-500">
      <Icon name="clock" className="h-4 w-4" />
      {label}
    </span>
  );
}

export function PageLoading({ label }: { label?: string }) {
  return <div className="flex min-h-[40vh] items-center justify-center"><Loading label={label} /></div>;
}

export function Alert({ children, tone = 'error', title }: { children?: ReactNode; tone?: 'error' | 'info' | 'warning'; title?: string }) {
  if (!children && !title) return null;
  const icon: IconName = tone === 'info' ? 'info' : 'alert';
  const cls = tone === 'error' ? 'border-neutral-950 bg-white' : tone === 'warning' ? 'border-neutral-950 bg-neutral-50' : 'border-neutral-300 bg-neutral-50';
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex gap-3 rounded-md border border-l-4 px-4 py-3 text-sm ${cls}`}>
      <Icon name={icon} className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">
        {title && <div className="font-semibold text-neutral-950">{title}</div>}
        {children && <div className={title ? 'mt-0.5 text-neutral-700' : 'text-neutral-900'}>{children}</div>}
      </div>
    </div>
  );
}

type BadgeTone = 'solid' | 'outline' | 'muted' | 'dashed';
export function Badge({ tone = 'muted', children, icon }: { tone?: BadgeTone; children: ReactNode; icon?: IconName }) {
  const cls = {
    solid: 'border-neutral-950 bg-neutral-950 text-white',
    outline: 'border-neutral-950 bg-white text-neutral-950',
    muted: 'border-neutral-200 bg-neutral-100 text-neutral-700',
    dashed: 'border-dashed border-neutral-500 bg-white text-neutral-800',
  }[tone];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-2xs font-semibold ${cls}`}>
      {icon && <Icon name={icon} className="h-3 w-3" strokeWidth={2.25} />}
      {children}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const tone: Record<Severity, BadgeTone> = { high: 'solid', medium: 'outline', low: 'muted' };
  return <Badge tone={tone[severity]}>{severity.toUpperCase()}</Badge>;
}

export function VerdictBadge({ verdict, score }: { verdict: Verdict; score?: number }) {
  const tone: Record<Verdict, BadgeTone> = { Flagged: 'solid', Review: 'dashed', Clean: 'muted' };
  const icon: Record<Verdict, IconName> = { Flagged: 'flag', Review: 'eye', Clean: 'check' };
  return (
    <Badge tone={tone[verdict]} icon={icon[verdict]}>
      {verdict}
      {score != null && <span className="ml-1 font-mono font-medium opacity-80">{score}</span>}
    </Badge>
  );
}

export function StatusBadge({ status }: { status: SessionStatus }) {
  const tone: Record<SessionStatus, BadgeTone> = { assigned: 'muted', a1: 'solid', break: 'dashed', a2: 'solid', completed: 'outline' };
  return <Badge tone={tone[status]}>{STATUS_LABEL[status]}</Badge>;
}

export function PageHeader({ title, description, actions, back }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <div className="mb-6">
      {back && (
        <Link to={back.to} className="no-print mb-3 inline-flex items-center gap-1 text-[13px] text-neutral-500 hover:text-neutral-950">
          <Icon name="chevronLeft" className="h-3.5 w-3.5" /> {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[22px] font-semibold tracking-tight text-neutral-950">{title}</h1>
          {description && <p className="mt-1 max-w-3xl text-sm text-neutral-600">{description}</p>}
        </div>
        {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function Empty({ icon = 'info', title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <span className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full border border-neutral-200 bg-neutral-50 text-neutral-500">
        <Icon name={icon} className="h-5 w-5" />
      </span>
      <div className="font-medium text-neutral-900">{title}</div>
      {children && <div className="mt-1 max-w-sm text-sm text-neutral-500">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Modal({ open, onClose, title, description, children, footer, size = 'md' }: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'md' | 'lg';
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-neutral-950/40 p-4 sm:py-16" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`w-full ${size === 'lg' ? 'max-w-3xl' : 'max-w-lg'} rounded-lg border border-neutral-200 bg-white shadow-xl`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-neutral-950">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-neutral-500">{description}</p>}
          </div>
          <button className="btn-ghost btn-icon -mr-2 -mt-1" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-neutral-200 bg-neutral-50 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Stat({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: ReactNode; icon?: IconName }) {
  return (
    <div className="card px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-neutral-500">{label}</span>
        {icon && <Icon name={icon} className="h-4 w-4 text-neutral-400" />}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-neutral-950">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-neutral-500">{hint}</div>}
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search…' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative">
      <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
      <input className="input w-64 pl-8" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="inline-flex rounded-md border border-neutral-300 bg-white p-0.5" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-7 rounded px-3 text-[13px] font-medium ${value === o.value ? 'bg-neutral-950 text-white' : 'text-neutral-600 hover:text-neutral-950'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: string; count?: number }[] }) {
  return (
    <div className="no-print flex gap-6 border-b border-neutral-200" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.value}
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={`-mb-px border-b-2 pb-2.5 text-sm font-medium ${value === t.value ? 'border-neutral-950 text-neutral-950' : 'border-transparent text-neutral-500 hover:text-neutral-900'}`}
        >
          {t.label}
          {t.count != null && <span className="ml-1.5 rounded bg-neutral-100 px-1.5 py-0.5 text-2xs font-semibold text-neutral-600">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

/** Re-renders every `ms` and returns the current time (optionally server-adjusted). */
export function useNow(ms = 1000, offset = 0) {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now() + offset), ms);
    return () => window.clearInterval(t);
  }, [ms, offset]);
  return now;
}
