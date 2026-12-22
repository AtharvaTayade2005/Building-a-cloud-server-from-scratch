import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth.tsx';
import { ErrorAlert } from './components/Alert.tsx';
import { Layout } from './components/Layout.tsx';
import { Loading } from './components/Loading.tsx';
import { Activity } from './pages/Activity.tsx';
import { Cluster } from './pages/Cluster.tsx';
import { ChangePassword } from './pages/ChangePassword.tsx';
import { Dashboard } from './pages/Dashboard.tsx';
import { Launch } from './pages/Launch.tsx';
import { Login } from './pages/Login.tsx';
import { NotFound } from './pages/NotFound.tsx';
import { SshKeys } from './pages/SshKeys.tsx';
import { Templates } from './pages/Templates.tsx';
import { Users } from './pages/Users.tsx';
import { VmDetails } from './pages/VmDetails.tsx';
import { Vms } from './pages/Vms.tsx';

// The VNC code is large and only needed on this page, so it loads when it's opened.
const Screen = lazy(() => import('./pages/Screen.tsx'));

export function App() {
  const { me, problem } = useAuth();
  if (me === undefined) {
    return <main className="center">{problem ? <ErrorAlert error={problem} /> : <Loading />}</main>;
  }
  if (me === null) return <Login />;
  if (me.mustChangePassword) return <ChangePassword forced />;

  // This only hides pages. The server checks the role again on every request.
  const adminOnly = (page: ReactNode) => (me.role === 'admin' ? page : <NotFound />);
  return (
    <Routes>
      <Route path="/vms/:id/screen" element={<Suspense fallback={<main className="center"><Loading /></main>}><Screen /></Suspense>} />
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="/vms" element={<Vms />} />
        <Route path="/vms/:id/:tab?" element={<VmDetails />} />
        <Route path="/launch" element={<Launch />} />
        <Route path="/keys" element={<SshKeys />} />
        <Route path="/password" element={<ChangePassword />} />
        <Route path="/admin/cluster" element={adminOnly(<Cluster />)} />
        <Route path="/admin/users" element={adminOnly(<Users />)} />
        <Route path="/admin/templates" element={adminOnly(<Templates />)} />
        <Route path="/admin/activity" element={adminOnly(<Activity />)} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
