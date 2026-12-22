import { Link } from 'react-router-dom';

export function NotFound() {
  return (
    <>
      <h1>This page doesn't exist</h1>
      <p>The link may be old, or it may be for admins only.</p>
      <Link className="button" to="/">Go to the dashboard</Link>
    </>
  );
}
