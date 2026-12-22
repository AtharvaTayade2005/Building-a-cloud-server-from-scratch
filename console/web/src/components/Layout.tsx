import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api } from '../api.ts';
import { useAuth, useMe } from '../auth.tsx';
import { savedTheme, setTheme, type Theme } from '../theme.ts';

export function Brand() {
  return <span className="brand"><img src="/favicon.svg" alt="" width="28" height="28" />Lab Cloud</span>;
}

export function Layout() {
  const me = useMe();
  const { setMe } = useAuth();
  const navigate = useNavigate();
  const [theme, choose] = useState<Theme>(savedTheme);

  async function logout() {
    // Even if the server can't be reached, leave the logged-in pages.
    await api.logout().catch(() => {});
    navigate('/');
    setMe(null);
  }

  return (
    <>
      <a className="skip" href="#content">Skip to content</a>
      <header className="top">
        <Link to="/" aria-label="Lab Cloud, dashboard"><Brand /></Link>
        <nav aria-label="Main">
          <NavLink to="/" end>Dashboard</NavLink>
          <NavLink to="/vms">VMs</NavLink>
          <NavLink to="/keys">SSH keys</NavLink>
          {me.role === 'admin' && (
            <span className="nav-admin">
              <NavLink to="/admin/cluster">Cluster</NavLink>
              <NavLink to="/admin/users">Users</NavLink>
              <NavLink to="/admin/templates">Templates</NavLink>
              <NavLink to="/admin/activity">Activity log</NavLink>
            </span>
          )}
        </nav>
        <details className="menu">
          <summary>{me.username}</summary>
          <div>
            <label>
              Theme{' '}
              <select value={theme} onChange={(e) => { const t = e.target.value as Theme; choose(t); setTheme(t); }}>
                <option value="system">Same as device</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <Link to="/password">Change password</Link>
            <button type="button" onClick={() => void logout()}>Log out</button>
          </div>
        </details>
      </header>
      <main id="content"><Outlet /></main>
    </>
  );
}
