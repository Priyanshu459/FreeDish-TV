import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/global.css';
import { App } from './App.js';
import { initApiAuthToken, initApiBaseUrl, isTauriRuntime } from './api/baseUrl.js';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root container #root not found in document.');
}

const root = createRoot(rootEl);

function renderApp() {
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

function renderTauriLoading() {
  root.render(
    <StrictMode>
      <main
        style={{
          minBlockSize: '100dvb',
          display: 'grid',
          placeItems: 'center',
          padding: '2rem',
          backgroundColor: 'var(--bg-canvas)',
          color: 'var(--text-primary)',
          textAlign: 'center',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <h1 style={{ margin: 0, fontSize: '1.125rem', fontWeight: 700 }}>
            FreeDish TV
          </h1>
          <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
            Starting local broadcast engine…
          </p>
        </div>
      </main>
    </StrictMode>,
  );
}

function renderTauriError(message: string, onRetry: () => void) {
  root.render(
    <StrictMode>
      <main
        style={{
          minBlockSize: '100dvb',
          display: 'grid',
          placeItems: 'center',
          padding: '2rem',
          backgroundColor: 'var(--bg-canvas)',
          color: 'var(--text-primary)',
          textAlign: 'center',
        }}
      >
        <div
          role="alert"
          style={{
            maxInlineSize: '420px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '0.875rem',
            padding: '1.5rem',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-subtle)',
            backgroundColor: 'var(--bg-surface)',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '1.0625rem', fontWeight: 600 }}>
            Unable to start FreeDish TV backend
          </h1>
          <p style={{ margin: 0, fontSize: '0.84375rem', color: 'var(--text-secondary)' }}>
            {message}
          </p>
          <button type="button" className="btn-primary" onClick={onRetry}>
            Retry
          </button>
        </div>
      </main>
    </StrictMode>,
  );
}

function bootstrapTauriApp() {
  renderTauriLoading();
  void Promise.all([initApiBaseUrl(), initApiAuthToken()])
    .then(() => {
      renderApp();
    })
    .catch((err: unknown) => {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'Local sidecar failed to initialize.';
      renderTauriError(message, bootstrapTauriApp);
    });
}

if (isTauriRuntime()) {
  bootstrapTauriApp();
} else {
  renderApp();
}
