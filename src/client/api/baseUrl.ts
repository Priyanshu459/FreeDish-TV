interface TauriInternals {
  invoke?: <T = unknown>(
    cmd: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
}

interface WindowWithTauri extends Window {
  __TAURI_INTERNALS__?: TauriInternals;
}

const LOOPBACK_BACKEND_URL_RE = /^http:\/\/127\.0\.0\.1:\d+$/;

let cachedBaseUrl = '';

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const tauri = (window as WindowWithTauri).__TAURI_INTERNALS__;
  return Boolean(tauri && typeof tauri.invoke === 'function');
}

export async function initApiBaseUrl(): Promise<string> {
  if (!isTauriRuntime()) {
    cachedBaseUrl = '';
    return '';
  }

  const invoke = (window as WindowWithTauri).__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== 'function') {
    cachedBaseUrl = '';
    throw new Error('Tauri IPC invoke bridge is unavailable.');
  }

  const url = await invoke<string>('get_backend_url');
  if (typeof url !== 'string' || !LOOPBACK_BACKEND_URL_RE.test(url)) {
    cachedBaseUrl = '';
    throw new Error(
      `Invalid sidecar backend URL received from Tauri IPC: ${String(url)}`,
    );
  }

  const port = Number(url.slice('http://127.0.0.1:'.length));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    cachedBaseUrl = '';
    throw new Error(`Invalid sidecar backend port in URL: ${url}`);
  }

  cachedBaseUrl = url;
  return cachedBaseUrl;
}

export function getApiBaseUrl(): string {
  return cachedBaseUrl;
}

export function resolveApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return cachedBaseUrl ? `${cachedBaseUrl}${normalizedPath}` : normalizedPath;
}

export function resetApiBaseUrlForTest(): void {
  cachedBaseUrl = '';
}
