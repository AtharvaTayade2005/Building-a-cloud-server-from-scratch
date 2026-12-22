import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App.tsx';
import { AuthProvider } from './auth.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { applySavedTheme } from './theme.ts';
import './styles.css';

applySavedTheme();
createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <AuthProvider>
      <ErrorBoundary><App /></ErrorBoundary>
    </AuthProvider>
  </BrowserRouter>,
);
