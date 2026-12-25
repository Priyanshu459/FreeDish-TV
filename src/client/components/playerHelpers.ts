export interface AudioTrackCandidate {
  audioCodec?: string;
  default?: boolean;
  name?: string;
  lang?: string;
}

export interface MatchSegment {
  text: string;
  match: boolean;
}

export function shouldShowTimelineSlider(
  isLive: boolean,
  isSeekable: boolean,
): boolean {
  return !isLive && isSeekable;
}

export function pickBestAudioTrackIndex(
  tracks: ReadonlyArray<AudioTrackCandidate>,
  isCodecSupported: (codec: string) => boolean,
  currentIndex: number,
): number {
  if (tracks.length === 0) {
    return -1;
  }

  const isTrackUsable = (track: AudioTrackCandidate): boolean => {
    const codec = track.audioCodec?.trim();
    if (!codec) {
      return true;
    }
    return isCodecSupported(codec);
  };

  if (
    currentIndex >= 0 &&
    currentIndex < tracks.length &&
    isTrackUsable(tracks[currentIndex])
  ) {
    return currentIndex;
  }

  const defaultSupported = tracks.findIndex(
    (track) => Boolean(track.default) && isTrackUsable(track),
  );
  if (defaultSupported >= 0) {
    return defaultSupported;
  }

  const firstSupported = tracks.findIndex((track) => isTrackUsable(track));
  if (firstSupported >= 0) {
    return firstSupported;
  }

  const defaultAny = tracks.findIndex((track) => Boolean(track.default));
  if (defaultAny >= 0) {
    return defaultAny;
  }

  return 0;
}

export function isValidLogoImage(
  naturalWidth: number,
  naturalHeight: number,
): boolean {
  return naturalWidth >= 16 && naturalHeight >= 16;
}

export function splitMatchSegments(text: string, query: string): MatchSegment[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [{ text, match: false }];
  }

  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const segments: MatchSegment[] = [];

  let cursor = 0;
  while (cursor < text.length) {
    const hit = lowerText.indexOf(lowerQuery, cursor);
    if (hit === -1) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (hit > cursor) {
      segments.push({ text: text.slice(cursor, hit), match: false });
    }
    segments.push({
      text: text.slice(hit, hit + trimmed.length),
      match: true,
    });
    cursor = hit + trimmed.length;
  }

  return segments.length > 0 ? segments : [{ text, match: false }];
}

export function formatChannelCount(count: number): string {
  return new Intl.NumberFormat('en-US').format(count);
}

/**
 * YouTube-like smooth adaptive live HLS configuration.
 * Avoids aggressive LL-HLS edge chasing on standard 4-6s IPTV segments so streams
 * maintain a healthy jitter buffer instead of stalling and micro-freezing.
 */
export function buildSmoothHlsConfig() {
  return {
    enableWorker: true,
    capLevelToPlayerSize: true,
    startLevel: -1,
    testBandwidth: true,
    lowLatencyMode: false,
    liveSyncDurationCount: 4,
    liveMaxLatencyDurationCount: 10,
    maxLiveSyncPlaybackRate: 1.05,
    maxBufferLength: 30,
    maxMaxBufferLength: 60,
    maxBufferSize: 60 * 1000 * 1000,
    maxBufferHole: 0.5,
    highBufferWatchdogPeriod: 2,
    nudgeOffset: 0.1,
    nudgeMaxRetry: 5,
    backBufferLength: 30,
    abrEwmaDefaultEstimate: 1_200_000,
    abrBandWidthFactor: 0.9,
    abrBandWidthUpFactor: 0.7,
    manifestLoadingMaxRetry: 2,
    manifestLoadingRetryDelay: 500,
    levelLoadingMaxRetry: 4,
    levelLoadingRetryDelay: 750,
    fragLoadingMaxRetry: 4,
    fragLoadingRetryDelay: 750,
    fragLoadingMaxRetryTimeout: 8_000,
  };
}

export function hasOnlyUnsupportedVideoCodec(
  codecsList: ReadonlyArray<string>,
  isSupported: (mime: string) => boolean,
): boolean {
  const videoCodecs: string[] = [];
  for (const entry of codecsList) {
    for (const rawPart of entry.split(',')) {
      const codec = rawPart.trim();
      if (!codec) continue;
      if (/^(avc1|avc3|hvc1|hev1|vp09|vp9|av01)/i.test(codec)) {
        videoCodecs.push(codec);
      }
    }
  }
  if (videoCodecs.length === 0) {
    return false;
  }
  return videoCodecs.every((codec) => !isSupported(`video/mp4; codecs="${codec}"`));
}

export interface StreamFailureInput {
  code?: string;
  message?: string;
  status?: number;
  codecs?: ReadonlyArray<string>;
}

export interface StreamFailureDiagnosis {
  code: string;
  title: string;
  message: string;
  canRetryDirect: boolean;
}

export function classifyStreamFailure(
  error: StreamFailureInput,
  isCodecSupported: (mime: string) => boolean,
): StreamFailureDiagnosis {
  const codecs = error.codecs ?? [];
  const onlyUnsupported = hasOnlyUnsupportedVideoCodec(codecs, isCodecSupported);
  const mentionsHevc = codecs.some((c) => /\b(hvc1|hev1)\b/i.test(c));

  if (onlyUnsupported && mentionsHevc) {
    return {
      code: 'CODEC_HEVC_UNSUPPORTED',
      title: 'Codec Not Supported (HEVC)',
      message:
        'This stream uses H.265/HEVC video, which requires Windows HEVC Video Extensions in this player. Copy the stream URL to open it in VLC or switch channels.',
      canRetryDirect: false,
    };
  }

  const code = error.code || 'STREAM_ERROR';
  const status = error.status;
  const isDeadHttp = status === 404 || status === 410 || status === 451;
  const isRecoverableTransport =
    !isDeadHttp &&
    (status === 403 ||
      code === 'HTTP_403' ||
      code === 'NETWORK_ERROR' ||
      code === 'UPSTREAM_TIMEOUT' ||
      code === 'UPSTREAM_NETWORK_ERROR' ||
      code === 'MANIFEST_LOAD_ERROR');

  return {
    code,
    title: 'Stream Unavailable',
    message:
      error.message ||
      'Unable to play this stream right now. Try retrying or switch channels.',
    canRetryDirect: isRecoverableTransport,
  };
}
