import { NavLink } from 'react-router-dom';

/** Each tab has its own address, so a tab can be linked to and the back button works. */
export function Tabs({ label, tabs }: { label: string; tabs: { to: string; label: string }[] }) {
  return (
    <nav className="tabs" aria-label={label}>
      {tabs.map((t) => <NavLink key={t.to} to={t.to} end>{t.label}</NavLink>)}
    </nav>
  );
}
