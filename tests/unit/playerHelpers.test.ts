import { describe, expect, it } from 'vitest';
import {
  buildSmoothHlsConfig,
  classifyStreamFailure,
  formatChannelCount,
  hasOnlyUnsupportedVideoCodec,
  isSafePublicLogoUrl,
  isValidLogoImage,
  pickBestAudioTrackIndex,
  shouldShowTimelineSlider,
  splitMatchSegments,
} from '../../src/client/components/playerHelpers.js';

describe('playerHelpers', () => {
  describe('shouldShowTimelineSlider', () => {
    it('hides the running timeline bar on live broadcasts even if a DVR window is seekable', () => {
      expect(shouldShowTimelineSlider(true, true)).toBe(false);
      expect(shouldShowTimelineSlider(true, false)).toBe(false);
      expect(shouldShowTimelineSlider(false, false)).toBe(false);
    });

    it('shows the slim scrub bar only for finite seekable VOD streams', () => {
      expect(shouldShowTimelineSlider(false, true)).toBe(true);
    });
  });

  describe('pickBestAudioTrackIndex', () => {
    const aacOnlySupport = (codec: string) => codec.toLowerCase().includes('mp4a');

    it('returns -1 when no audio tracks exist', () => {
      expect(pickBestAudioTrackIndex([], aacOnlySupport, -1)).toBe(-1);
    });

    it('keeps the currently selected track if it is valid and supported', () => {
      const tracks = [
        { name: 'AC3', audioCodec: 'ac-3', default: true },
        { name: 'AAC', audioCodec: 'mp4a.40.2', default: false },
      ];
      expect(pickBestAudioTrackIndex(tracks, aacOnlySupport, 1)).toBe(1);
    });

    it('switches away from an unsupported default codec to a browser-decodable track', () => {
      const tracks = [
        { name: 'Dolby', audioCodec: 'ec-3', default: true },
        { name: 'Stereo AAC', audioCodec: 'mp4a.40.2', default: false },
      ];
      expect(pickBestAudioTrackIndex(tracks, aacOnlySupport, 0)).toBe(1);
      expect(pickBestAudioTrackIndex(tracks, aacOnlySupport, -1)).toBe(1);
    });

    it('falls back to the default or first track when codec metadata is missing', () => {
      const tracks = [
        { name: 'Hindi', default: false },
        { name: 'English', default: true },
      ];
      expect(pickBestAudioTrackIndex(tracks, aacOnlySupport, -1)).toBe(1);
    });

    it('falls back to index 0 when no track is marked default or supported', () => {
      const tracks = [
        { name: 'Track 1', audioCodec: 'ac-3' },
        { name: 'Track 2', audioCodec: 'mp2' },
      ];
      expect(pickBestAudioTrackIndex(tracks, aacOnlySupport, -1)).toBe(0);
    });
  });

  describe('isValidLogoImage', () => {
    it('rejects 1x1 transparent pixels and tiny icons that would blank out monograms', () => {
      expect(isValidLogoImage(0, 0)).toBe(false);
      expect(isValidLogoImage(1, 1)).toBe(false);
      expect(isValidLogoImage(15, 16)).toBe(false);
      expect(isValidLogoImage(16, 15)).toBe(false);
    });

    it('accepts genuine network logo images >= 16x16', () => {
      expect(isValidLogoImage(16, 16)).toBe(true);
      expect(isValidLogoImage(320, 180)).toBe(true);
    });
  });

  describe('splitMatchSegments', () => {
    it('returns a single unmatched segment when query is blank', () => {
      expect(splitMatchSegments('DD National', '')).toEqual([
        { text: 'DD National', match: false },
      ]);
      expect(splitMatchSegments('DD National', '   ')).toEqual([
        { text: 'DD National', match: false },
      ]);
    });

    it('splits case-insensitive literal matches safely without regex injection', () => {
      expect(splitMatchSegments('DD News HD', 'news')).toEqual([
        { text: 'DD ', match: false },
        { text: 'News', match: true },
        { text: ' HD', match: false },
      ]);
      expect(splitMatchSegments('Channel (HD)*?', '(hd)*?')).toEqual([
        { text: 'Channel ', match: false },
        { text: '(HD)*?', match: true },
      ]);
    });

    it('highlights multiple non-overlapping occurrences', () => {
      expect(splitMatchSegments('DD News DD', 'dd')).toEqual([
        { text: 'DD', match: true },
        { text: ' News ', match: false },
        { text: 'DD', match: true },
      ]);
    });
  });

  describe('formatChannelCount', () => {
    it('formats channel counts cleanly for human reading', () => {
      expect(formatChannelCount(0)).toBe('0');
      expect(formatChannelCount(42)).toBe('42');
      expect(formatChannelCount(1500)).toBe('1,500');
    });
  });

  describe('buildSmoothHlsConfig', () => {
    it('disables aggressive LL-HLS edge chasing and configures YouTube-like live buffering cushion', () => {
      const cfg = buildSmoothHlsConfig();
      expect(cfg.enableWorker).toBe(true);
      expect(cfg.lowLatencyMode).toBe(false);
      expect(cfg.capLevelToPlayerSize).toBe(true);
      expect(cfg.liveSyncDurationCount).toBeGreaterThanOrEqual(4);
      expect(cfg.liveMaxLatencyDurationCount).toBeGreaterThanOrEqual(10);
      expect(cfg.maxBufferLength).toBeGreaterThanOrEqual(30);
      expect(cfg.maxMaxBufferLength).toBeGreaterThanOrEqual(60);
      expect(cfg.maxBufferHole).toBeGreaterThanOrEqual(0.5);
      expect(cfg.highBufferWatchdogPeriod).toBeGreaterThanOrEqual(2);
      expect(cfg.nudgeMaxRetry).toBeGreaterThanOrEqual(5);
      expect(cfg.maxLiveSyncPlaybackRate).toBeLessThanOrEqual(1.06);
      expect(cfg.fragLoadingMaxRetry).toBeGreaterThanOrEqual(4);
      expect(cfg.manifestLoadingMaxRetry).toBeGreaterThanOrEqual(2);
      expect(cfg.levelLoadingMaxRetry).toBeGreaterThanOrEqual(4);
      expect(cfg.startFragPrefetch).toBe(true);
    });
  });

  describe('hasOnlyUnsupportedVideoCodec', () => {
    it('returns true when manifest only declares unsupported HEVC video codecs', () => {
      expect(
        hasOnlyUnsupportedVideoCodec(
          ['hvc1.1.4.L120.90,mp4a.40.2'],
          (mime) => mime.includes('avc1'),
        ),
      ).toBe(true);
    });

    it('returns false when at least one variant declares a supported H.264 codec', () => {
      expect(
        hasOnlyUnsupportedVideoCodec(
          ['avc1.640028,mp4a.40.2', 'hvc1.1.4.L120.90,mp4a.40.2'],
          (mime) => mime.includes('avc1'),
        ),
      ).toBe(false);
    });

    it('returns false when codec metadata is empty', () => {
      expect(hasOnlyUnsupportedVideoCodec([], () => false)).toBe(false);
    });
  });

  describe('classifyStreamFailure', () => {
    it('diagnoses HEVC-only streams as non-retryable codec mismatch with clear title and guidance', () => {
      const result = classifyStreamFailure(
        { code: 'MEDIA_DECODE_ERROR', codecs: ['hvc1.1.4.L120.90,mp4a.40.2'] },
        (mime) => mime.includes('avc1'),
      );
      expect(result.code).toBe('CODEC_HEVC_UNSUPPORTED');
      expect(result.title).toContain('HEVC');
      expect(result.message).toMatch(/H\.265|HEVC/i);
      expect(result.canRetryDirect).toBe(false);
    });

    it('marks recoverable HTTP 403 and CORS/network failures as eligible for Proxy/Direct fallback', () => {
      expect(
        classifyStreamFailure({ code: 'HTTP_403', status: 403 }, () => true)
          .canRetryDirect,
      ).toBe(true);
      expect(
        classifyStreamFailure({ code: 'NETWORK_ERROR' }, () => true)
          .canRetryDirect,
      ).toBe(true);
    });

    it('marks HTTP 404 dead streams as non-retryable via alternate transport', () => {
      const result = classifyStreamFailure(
        { code: 'UPSTREAM_HTTP_ERROR', status: 404 },
        () => true,
      );
      expect(result.canRetryDirect).toBe(false);
    });

    it('marks STREAM_STALLED and FRAG_STALL_ERROR as non-retryable via alternate transport', () => {
      expect(
        classifyStreamFailure(
          { code: 'STREAM_STALLED', message: 'Stalled on startup' },
          () => true,
        ).canRetryDirect,
      ).toBe(false);
      expect(
        classifyStreamFailure(
          { code: 'FRAG_STALL_ERROR', message: 'Repeated fragment failures' },
          () => true,
        ).canRetryDirect,
      ).toBe(false);
    });
  });

  describe('isSafePublicLogoUrl', () => {
    it('allows clean public http/https logo URLs', () => {
      expect(isSafePublicLogoUrl('https://upload.wikimedia.org/logo.png')).toBe(true);
      expect(isSafePublicLogoUrl('http://cdn.example.org/channels/dd.png')).toBe(true);
    });

    it.each([
      '',
      '   ',
      'javascript:alert(1)',
      'data:image/png;base64,iVBORw0KGgo=',
      'file:///C:/Windows/win.ini',
      'https://user:pass@upload.wikimedia.org/logo.png',
      'http://127.0.0.1:4170/logo.png',
      'http://2130706433/logo.png',
      'http://0x7f000001/logo.png',
      'http://0177.0.0.1/logo.png',
      'http://100.64.0.1/logo.png',
      'http://192.168.1.1/logo.png',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.1/logo.png',
      'http://172.16.0.1/logo.png',
      'http://0.0.0.0/logo.png',
      'http://[::1]/logo.png',
      'http://[::]/logo.png',
      'http://[fe80::1]/logo.png',
      'http://[fc00::1]/logo.png',
      'http://[fd00::1]/logo.png',
      'http://[::ffff:127.0.0.1]/logo.png',
      'http://localhost/logo.png',
      'http://router.local/logo.png',
      'http://metadata.internal/logo.png',
    ])('blocks unsafe or non-public logo URL %j', (badUrl) => {
      expect(isSafePublicLogoUrl(badUrl)).toBe(false);
    });
  });
});
