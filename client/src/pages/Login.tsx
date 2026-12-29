import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import Icon, { type IconName } from '../components/Icon';
import { Alert, Field, Logo } from '../components/ui';

// Shown only while developing (npm run dev), never in a deployed build.
const DEMO = !import.meta.env.DEV ? [] : [
  { label: 'Administrator', email: 'admin@exam.local', password: 'admin123' },
  { label: 'Candidate', email: 'candidate@exam.local', password: 'candidate123' },
];

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'camera', title: 'Live camera proctoring', text: 'People count, identity, phones, headphones, gaze and more — analysed on the candidate’s device.' },
  { icon: 'shield', title: 'Evidence-backed incidents', text: 'Every incident is timestamped with a snapshot and confidence score for review.' },
  { icon: 'chart', title: 'Clear results', text: 'Automatic grading, a risk score and a written summary for every attempt.' },
];

export default function Login() {
  const { users, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const signedIn = (['admin', 'candidate'] as const).flatMap((r) => (users[r] ? [users[r]!] : []));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const u = await login(email, password);
      navigate(u.role === 'admin' ? '/admin' : '/candidate', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="hidden flex-col justify-between bg-neutral-950 px-12 py-10 text-white lg:flex">
        <Logo inverted subtitle="Proctored examination platform" />
        <div className="max-w-md">
          <h2 className="text-3xl font-semibold leading-tight tracking-tight">Secure, fair and fully monitored online assessments.</h2>
          <ul className="mt-10 space-y-6">
            {FEATURES.map((f) => (
              <li key={f.title} className="flex gap-4">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-neutral-700">
                  <Icon name={f.icon} className="h-[18px] w-[18px]" />
                </span>
                <div>
                  <div className="font-medium">{f.title}</div>
                  <div className="mt-0.5 text-sm leading-relaxed text-neutral-400">{f.text}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-neutral-500">Video is analysed in the candidate's browser. Only snapshots and a small live preview reach the examiner.</p>
      </aside>

      <main className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[380px]">
          <div className="mb-10 lg:hidden"><Logo subtitle="Proctored examination platform" /></div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-950">Sign in</h1>
          <p className="mt-1.5 text-sm text-neutral-600">Use the credentials provided by your exam administrator.</p>

          {signedIn.length > 0 && (
            <div className="mt-6 divide-y divide-neutral-200 rounded-md border border-neutral-200">
              {signedIn.map((u) => (
                <Link key={u.role} to={u.role === 'admin' ? '/admin' : '/candidate'} className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-neutral-50">
                  <span className="min-w-0">
                    <span className="block text-xs text-neutral-500">Signed in to the {u.role === 'admin' ? 'admin' : 'candidate'} portal</span>
                    <span className="block truncate font-medium text-neutral-950">{u.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 font-medium text-neutral-950">Continue <Icon name="chevronRight" className="h-4 w-4" /></span>
                </Link>
              ))}
            </div>
          )}

          <form onSubmit={submit} className="mt-8 space-y-4">
            <Field label="Email address" htmlFor="email">
              <input id="email" className="input h-10" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            </Field>
            <Field label="Password" htmlFor="password">
              <input id="password" className="input h-10" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </Field>
            {error && <Alert>{error}</Alert>}
            <button className="btn-primary h-10 w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </form>

          {DEMO.length > 0 && <div className="mt-10 rounded-md border border-neutral-200 bg-neutral-50 p-4">
            <div className="section-label">Demo accounts (development only)</div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {DEMO.map((d) => (
                <button key={d.email} type="button" className="btn-secondary btn-sm" onClick={() => { setEmail(d.email); setPassword(d.password); }}>
                  <Icon name={d.label === 'Administrator' ? 'shield' : 'user'} className="h-3.5 w-3.5" />
                  {d.label}
                </button>
              ))}
            </div>
          </div>}
        </div>
      </main>
    </div>
  );
}
