import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../../auth';
import Icon, { type IconName } from '../../components/Icon';
import { Logo } from '../../components/ui';

const NAV: { to: string; label: string; icon: IconName; end?: boolean }[] = [
  { to: '/admin', label: 'Live monitor', icon: 'monitor', end: true },
  { to: '/admin/results', label: 'Results', icon: 'chart' },
  { to: '/admin/exams', label: 'Exams', icon: 'file' },
  { to: '/admin/candidates', label: 'Candidates', icon: 'users' },
];

export default function AdminLayout() {
  const { user, logout } = useAuth();
  const initials = (user?.name ?? '?').split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="min-h-screen bg-neutral-50">
      {/* Sidebar (desktop) */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-neutral-200 bg-white lg:flex">
        <div className="flex h-16 items-center border-b border-neutral-200 px-5">
          <Logo subtitle="Administration" />
        </div>
        <nav className="flex-1 space-y-0.5 p-3">
          <div className="section-label px-3 pb-2 pt-2">Workspace</div>
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium ${isActive ? 'bg-neutral-950 text-white' : 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-950'}`
              }
            >
              <Icon name={n.icon} className="h-[18px] w-[18px]" />
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-neutral-200 p-3">
          <div className="flex items-center gap-3 rounded-md px-2 py-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-neutral-200 text-xs font-semibold text-neutral-700">{initials}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-neutral-900">{user?.name}</div>
              <div className="truncate text-xs text-neutral-500">{user?.email}</div>
            </div>
            <button className="btn-ghost btn-icon" onClick={logout} title="Sign out" aria-label="Sign out">
              <Icon name="logout" />
            </button>
          </div>
        </div>
      </aside>

      {/* Top bar (mobile / tablet) */}
      <header className="no-print sticky top-0 z-30 border-b border-neutral-200 bg-white lg:hidden">
        <div className="flex h-14 items-center justify-between px-4">
          <Logo />
          <button className="btn-ghost btn-sm" onClick={logout}><Icon name="logout" /> Sign out</button>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) => `flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-[13px] font-medium ${isActive ? 'bg-neutral-950 text-white' : 'text-neutral-600'}`}
            >
              <Icon name={n.icon} className="h-4 w-4" />
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>

      <main className="lg:pl-60">
        <div className="mx-auto max-w-[1360px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
