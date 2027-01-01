import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import Icon from '../components/Icon';
import { Logo } from '../components/ui';

/** Shown for any address that is not a page of the app (the server also answers 404). */
export default function NotFound() {
  const { user } = useAuth();
  const home = !user ? '/login' : user.role === 'admin' ? '/admin' : '/candidate';
  return (
    <div className="flex min-h-screen flex-col bg-neutral-50">
      <header className="border-b border-neutral-200 bg-white px-6 py-4"><Logo /></header>
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="card w-full max-w-md p-8 text-center">
          <div className="font-mono text-5xl font-semibold tracking-tight text-neutral-950">404</div>
          <h1 className="mt-3 text-lg font-semibold text-neutral-950">Page not found</h1>
          <p className="mt-1 text-sm text-neutral-600">The address you opened does not exist. Check the link, or continue from the start page.</p>
          <Link to={home} className="btn-primary mt-6">
            {user ? 'Go to dashboard' : 'Go to sign in'} <Icon name="chevronRight" />
          </Link>
        </div>
      </main>
    </div>
  );
}
