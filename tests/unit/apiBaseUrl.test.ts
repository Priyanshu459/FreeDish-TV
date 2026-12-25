import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channel } from '../../src/shared/types.js';
import {
  getApiBaseUrl,
  initApiBaseUrl,
  isTauriRuntime,
  resetApiBaseUrlForTest,
  resolveApiUrl,
} from '../../src/client/api/baseUrl.js';
import { resolveStreamUrl } from '../../src/client/components/VideoPlayer.js';

const SAMPLE_CHANNEL: Channel = {
  id: 'ch_dd_national',
  name: 'DD National',
  rawName: 'DD National',
  url: 'https://example.com/live/dd-national.m3u8',
  categories: ['General'],
  country: 'India',
  language: 'Hindi',
  sourceType: 'freedish',
  httpUserAgent: 'FreeDishPlayer/1.0',
  httpReferrer: 'https://prasarbharati.gov.in/',
};

describe('client API base URL wiring', () => {
  beforeEach(() => {
    resetApiBaseUrlForTest();
  });

  afterEach(() => {
    resetApiBaseUrlForTest();
    vi.unstubAllGlobals();
  });

  describe('non-Tauri browser environment', () => {
    it('detects non-Tauri runtime when __TAURI_INTERNALS__ is absent', async () => {
      vi.stubGlobal('window', {});

      expect(isTauriRuntime()).toBe(false);
      await expect(initApiBaseUrl()).resolves.toBe('');
      expect(getApiBaseUrl()).toBe('');
      expect(resolveApiUrl('/api/catalog')).toBe('/api/catalog');
      expect(resolveApiUrl('api/catalog')).toBe('/api/catalog');

      const proxied = resolveStreamUrl(SAMPLE_CHANNEL, true);
      expect(proxied.startsWith('/api/proxy?')).toBe(true);
      const parsed = new URL(proxied, 'http://localhost');
      expect(parsed.searchParams.get('url')).toBe(SAMPLE_CHANNEL.url);
      expect(parsed.searchParams.get('ua')).toBe(SAMPLE_CHANNEL.httpUserAgent);
      expect(parsed.searchParams.get('ref')).toBe(SAMPLE_CHANNEL.httpReferrer);

      expect(resolveStreamUrl(SAMPLE_CHANNEL, false)).toBe(SAMPLE_CHANNEL.url);
    });

    it('treats missing window (SSR/Node) as non-Tauri runtime', async () => {
      vi.stubGlobal('window', undefined);

      expect(isTauriRuntime()).toBe(false);
      await expect(initApiBaseUrl()).resolves.toBe('');
      expect(resolveApiUrl('/api/playlists/fetch')).toBe('/api/playlists/fetch');
    });
  });

  describe('Tauri desktop environment', () => {
    it('invokes get_backend_url, validates loopback URL, and prefixes API & proxy requests', async () => {
      const invoke = vi.fn().mockResolvedValue('http://127.0.0.1:54321');
      vi.stubGlobal('window', {
        __TAURI_INTERNALS__: { invoke },
      });

      expect(isTauriRuntime()).toBe(true);
      await expect(initApiBaseUrl()).resolves.toBe('http://127.0.0.1:54321');
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledWith('get_backend_url');

      expect(getApiBaseUrl()).toBe('http://127.0.0.1:54321');
      expect(resolveApiUrl('/api/catalog')).toBe(
        'http://127.0.0.1:54321/api/catalog',
      );
      expect(resolveApiUrl('api/playlists/fetch')).toBe(
        'http://127.0.0.1:54321/api/playlists/fetch',
      );

      const proxied = resolveStreamUrl(SAMPLE_CHANNEL, true);
      expect(proxied.startsWith('http://127.0.0.1:54321/api/proxy?')).toBe(true);
      const parsed = new URL(proxied);
      expect(parsed.searchParams.get('url')).toBe(SAMPLE_CHANNEL.url);
      expect(parsed.searchParams.get('ua')).toBe(SAMPLE_CHANNEL.httpUserAgent);
      expect(parsed.searchParams.get('ref')).toBe(SAMPLE_CHANNEL.httpReferrer);

      expect(resolveStreamUrl(SAMPLE_CHANNEL, false)).toBe(SAMPLE_CHANNEL.url);
    });

    it.each([
      'http://localhost:4170',
      'https://127.0.0.1:4170',
      'http://192.168.1.25:4170',
      'http://127.0.0.1',
      'http://127.0.0.1:4170/',
      'http://127.0.0.1:4170/api',
      'ws://127.0.0.1:4170',
      '',
      'not-a-url',
    ])('rejects invalid backend URL %j from sidecar IPC', async (badUrl) => {
      const invoke = vi.fn().mockResolvedValue(badUrl);
      vi.stubGlobal('window', {
        __TAURI_INTERNALS__: { invoke },
      });

      await expect(initApiBaseUrl()).rejects.toThrow();
      expect(getApiBaseUrl()).toBe('');
      expect(resolveApiUrl('/api/catalog')).toBe('/api/catalog');
    });

    it('propagates IPC failure when get_backend_url rejects', async () => {
      const invoke = vi.fn().mockRejectedValue(new Error('Sidecar exited early'));
      vi.stubGlobal('window', {
        __TAURI_INTERNALS__: { invoke },
      });

      await expect(initApiBaseUrl()).rejects.toThrow('Sidecar exited early');
      expect(getApiBaseUrl()).toBe('');
    });
  });
});
