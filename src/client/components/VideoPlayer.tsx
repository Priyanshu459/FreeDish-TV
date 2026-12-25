import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type React from 'react';
import Hls from 'hls.js';
import type {
  AudioTracksUpdatedData,
  ErrorData,
  LevelLoadedData,
  LevelSwitchedData,
  ManifestParsedData,
  MediaPlaylist,
  SubtitleTrackSwitchData,
  SubtitleTracksUpdatedData,
} from 'hls.js';
import {
  AlertTriangle,
  Captions,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Headphones,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RectangleHorizontal,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Star,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  Channel,
  MediaTrackOption,
  ProxyErrorBody,
  QualityLevelOption,
  StreamHealthStatus,
} from '../../shared/types.js';
import type { PlayerPrefs } from '../state/useAppState.js';
import {
  getApiAuthHeaders,
  resolveApiUrl,
  shouldAttachSidecarAuth,
} from '../api/baseUrl.js';
import {
  buildSmoothHlsConfig,
  classifyStreamFailure,
  isSafePublicLogoUrl,
  isValidLogoImage,
  pickBestAudioTrackIndex,
  shouldShowTimelineSlider,
} from './playerHelpers.js';
import './VideoPlayer.css';

const STARTUP_STALL_TIMEOUT_MS = 20_000;
const MAX_CONSECUTIVE_EMPTY_FRAG_ERRORS = 4;

export interface VideoPlayerProps {
  channel: Channel | null;
  isFavorite: boolean;
  prefs: PlayerPrefs;
  onUpdatePrefs: (patch: Partial<PlayerPrefs>) => void;
  onToggleFavorite: (channelId: string) => void;
  onStreamHealth?: (url: string, status: StreamHealthStatus) => void;
  onPrevChannel?: () => void;
  onNextChannel: () => void;
  onOpenShortcuts?: () => void;
}

type PlayerStatus = 'idle' | 'loading' | 'ready' | 'playing' | 'buffering' | 'error';

interface SeekBounds {
  min: number;
  max: number;
}

interface PlayerErrorState {
  code: string;
  title: string;
  message: string;
  status?: number;
}

interface VideoElementWithAudioMetrics extends HTMLVideoElement {
  webkitAudioDecodedByteCount?: number;
  mozHasAudio?: boolean;
}

export function resolveStreamUrl(channel: Channel, useProxy: boolean): string {
  if (!useProxy) {
    return channel.url;
  }
  const params = new URLSearchParams();
  params.set('url', channel.url);
  if (channel.httpUserAgent) {
    params.set('ua', channel.httpUserAgent);
  }
  if (channel.httpReferrer) {
    params.set('ref', channel.httpReferrer);
  }
  return resolveApiUrl(`/api/proxy?${params.toString()}`);
}

function computeMonogram(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return 'TV';
}

function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '00:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

function isAudioCodecSupported(codec: string): boolean {
  const normalized = codec.trim();
  if (!normalized) {
    return true;
  }
  const mime = `audio/mp4; codecs="${normalized}"`;
  if (
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function' &&
    MediaSource.isTypeSupported(mime)
  ) {
    return true;
  }
  if (typeof document !== 'undefined') {
    const probe = document.createElement('video');
    const result = probe.canPlayType(mime);
    return result === 'probably' || result === 'maybe';
  }
  return true;
}

function buildQualityOptions(levels: Hls['levels']): QualityLevelOption[] {
  const byHeight = new Map<number, QualityLevelOption>();
  const unlabeled: QualityLevelOption[] = [];

  levels.forEach((level, index) => {
    const height = Number.isFinite(level.height) ? level.height : 0;
    const bitrate = Number.isFinite(level.bitrate) ? level.bitrate : 0;
    if (height > 0) {
      const existing = byHeight.get(height);
      if (!existing || bitrate > existing.bitrate) {
        byHeight.set(height, {
          index,
          label: `${height}p`,
          height,
          bitrate,
        });
      }
    } else {
      const kbps = bitrate > 0 ? Math.round(bitrate / 1000) : 0;
      unlabeled.push({
        index,
        label: kbps > 0 ? `${kbps} kbps` : `Level ${index + 1}`,
        height: 0,
        bitrate,
      });
    }
  });

  const concrete = [...byHeight.values(), ...unlabeled].sort((a, b) => {
    if (b.height !== a.height) {
      return b.height - a.height;
    }
    return b.bitrate - a.bitrate;
  });

  return [
    { index: -1, label: 'Auto (ABR)', height: 0, bitrate: 0 },
    ...concrete,
  ];
}

function mapMediaTracks(
  tracks: readonly MediaPlaylist[],
  fallbackPrefix: string,
): MediaTrackOption[] {
  return tracks.map((track, idx) => {
    const name = track.name?.trim();
    const lang = track.lang?.trim();
    const label =
      name && lang && name.toLowerCase() !== lang.toLowerCase()
        ? `${name} (${lang})`
        : name || lang || `${fallbackPrefix} ${idx + 1}`;
    return {
      id: idx,
      label,
      ...(lang ? { lang } : {}),
    };
  });
}

function isVideoCodecSupported(mime: string): boolean {
  if (
    typeof MediaSource !== 'undefined' &&
    typeof MediaSource.isTypeSupported === 'function'
  ) {
    return MediaSource.isTypeSupported(mime);
  }
  if (typeof document !== 'undefined') {
    const probe = document.createElement('video');
    const result = probe.canPlayType(mime);
    return result === 'probably' || result === 'maybe';
  }
  return true;
}

function collectLevelCodecs(levels: Hls['levels'] | undefined): string[] {
  if (!levels || levels.length === 0) {
    return [];
  }
  const codecs: string[] = [];
  for (const level of levels) {
    if (level.codecSet && level.codecSet.trim()) {
      codecs.push(level.codecSet.trim());
    } else if (level.videoCodec && level.videoCodec.trim()) {
      codecs.push(level.videoCodec.trim());
    }
  }
  return codecs;
}

function extractProxyError(data: ErrorData, levelCodecs: readonly string[] = []): PlayerErrorState {
  const candidates: string[] = [];

  if (data.networkDetails && typeof data.networkDetails === 'object') {
    const detailsObj = data.networkDetails as { responseText?: unknown };
    if (typeof detailsObj.responseText === 'string' && detailsObj.responseText.trim()) {
      candidates.push(detailsObj.responseText);
    }
  }
  if (typeof data.response?.text === 'string' && data.response.text.trim()) {
    candidates.push(data.response.text);
  }
  if (typeof data.response?.data === 'string' && data.response.data.trim()) {
    candidates.push(data.response.data);
  }

  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw) as Partial<ProxyErrorBody>;
      if (parsed.error && typeof parsed.error.message === 'string') {
        const diagnosed = classifyStreamFailure(
          {
            code: parsed.error.code || 'STREAM_ERROR',
            message: parsed.error.message,
            status: parsed.error.upstreamStatus ?? data.response?.code,
            codecs: levelCodecs,
          },
          isVideoCodecSupported,
        );
        return {
          code: diagnosed.code,
          title: diagnosed.title,
          message: diagnosed.message,
          status: parsed.error.upstreamStatus ?? data.response?.code,
        };
      }
    } catch {
      // Non-JSON payload; ignore
    }
  }

  if (
    data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
    data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT ||
    data.details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT
  ) {
    return {
      code: 'UPSTREAM_TIMEOUT',
      title: 'Stream Unavailable',
      message: 'The stream timed out before responding. Retry or switch channels.',
    };
  }

  if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
    const status = data.response?.code;
    const diagnosed = classifyStreamFailure(
      {
        code: status ? `HTTP_${status}` : 'NETWORK_ERROR',
        message:
          data.reason ||
          (status
            ? `Stream returned HTTP ${status}. The channel may be offline or geo-restricted.`
            : 'Unable to reach this stream. It may be offline or blocked by CORS.'),
        status,
        codecs: levelCodecs,
      },
      isVideoCodecSupported,
    );
    return {
      code: diagnosed.code,
      title: diagnosed.title,
      message: diagnosed.message,
      status,
    };
  }

  if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
    const diagnosed = classifyStreamFailure(
      {
        code: 'MEDIA_DECODE_ERROR',
        message: 'This stream format or codec could not be decoded in your browser.',
        codecs: levelCodecs,
      },
      isVideoCodecSupported,
    );
    return {
      code: diagnosed.code,
      title: diagnosed.title,
      message: diagnosed.message,
    };
  }

  const diagnosed = classifyStreamFailure(
    {
      code: String(data.details || 'PLAYBACK_ERROR').toUpperCase(),
      message: data.error?.message || 'Playback interrupted while loading this channel.',
      codecs: levelCodecs,
    },
    isVideoCodecSupported,
  );
  return {
    code: diagnosed.code,
    title: diagnosed.title,
    message: diagnosed.message,
  };
}

function readNativeTextTracks(video: HTMLVideoElement): {
  options: MediaTrackOption[];
  selected: number;
} {
  const list = video.textTracks;
  const options: MediaTrackOption[] = [];
  let selected = -1;

  for (let i = 0; i < list.length; i += 1) {
    const track = list[i];
    if (track.kind !== 'subtitles' && track.kind !== 'captions') {
      continue;
    }
    const label = track.label || track.language || `Captions ${options.length + 1}`;
    options.push({
      id: i,
      label,
      ...(track.language ? { lang: track.language } : {}),
    });
    if (track.mode === 'showing' && selected === -1) {
      selected = i;
    }
  }
  return { options, selected };
}

export function VideoPlayer({
  channel,
  isFavorite,
  prefs,
  onUpdatePrefs,
  onToggleFavorite,
  onStreamHealth,
  onPrevChannel,
  onNextChannel,
  onOpenShortcuts,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const logoImgRef = useRef<HTMLImageElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const isNativeHlsRef = useRef<boolean>(false);
  const lastSubtitleRef = useRef<number>(0);
  const prefsRef = useRef<PlayerPrefs>(prefs);
  prefsRef.current = prefs;
  const onStreamHealthRef = useRef(onStreamHealth);
  onStreamHealthRef.current = onStreamHealth;
  const autoFallbackAttemptedForRef = useRef<string | null>(null);
  const hasRenderedFrameRef = useRef<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  const qualitySelectId = useId();
  const captionsSelectId = useId();
  const audioSelectId = useId();

  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [transportOverride, setTransportOverride] = useState<{
    key: string;
    useProxy: boolean;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [logoFailed, setLogoFailed] = useState<boolean>(false);
  const [logoLoaded, setLogoLoaded] = useState<boolean>(false);

  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>(
    channel ? 'loading' : 'idle',
  );
  const [showSpinner, setShowSpinner] = useState<boolean>(false);
  const [errorState, setErrorState] = useState<PlayerErrorState | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [autoplayMuted, setAutoplayMuted] = useState<boolean>(false);
  const [audioHint, setAudioHint] = useState<string | null>(null);

  const [qualityLevels, setQualityLevels] = useState<QualityLevelOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const [activeHeight, setActiveHeight] = useState<number>(0);

  const [subtitleTracks, setSubtitleTracks] = useState<MediaTrackOption[]>([]);
  const [selectedSubtitle, setSelectedSubtitle] = useState<number>(-1);

  const [audioTracks, setAudioTracks] = useState<MediaTrackOption[]>([]);
  const [selectedAudio, setSelectedAudio] = useState<number>(-1);

  const [isLive, setIsLive] = useState<boolean>(false);
  const [behindLive, setBehindLive] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(NaN);
  const [seekBounds, setSeekBounds] = useState<SeekBounds | null>(null);
  const [bufferedPct, setBufferedPct] = useState<number>(0);

  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isPip, setIsPip] = useState<boolean>(false);

  const pipSupported =
    typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  const effectiveMuted = prefs.muted || autoplayMuted;
  const loadKey = channel ? `${channel.id}:${reloadNonce}` : '';
  const effectiveUseProxy =
    transportOverride && transportOverride.key === loadKey
      ? transportOverride.useProxy
      : prefs.useProxy;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCopiedUrl(false);
    autoFallbackAttemptedForRef.current = null;
  }, [channel?.id, reloadNonce]);

  const safeLogoUrl =
    channel?.logo && isSafePublicLogoUrl(channel.logo) ? channel.logo : undefined;

  useEffect(() => {
    setLogoFailed(false);
    const img = logoImgRef.current;
    if (safeLogoUrl && img?.complete && isValidLogoImage(img.naturalWidth, img.naturalHeight)) {
      setLogoLoaded(true);
    } else {
      setLogoLoaded(false);
    }
  }, [channel?.id, safeLogoUrl]);

  // Delay loading/buffering spinner so brief live-edge updates never flash distractingly
  useEffect(() => {
    if (playerStatus === 'loading' || playerStatus === 'buffering') {
      const timer = window.setTimeout(() => {
        setShowSpinner(true);
      }, 400);
      return () => {
        window.clearTimeout(timer);
      };
    }
    setShowSpinner(false);
    return undefined;
  }, [playerStatus]);

  // Keep video element audio properties synchronized with persisted prefs + temporary autoplay mute
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.volume = prefs.volume;
    video.muted = prefs.muted || autoplayMuted;
  }, [prefs.volume, prefs.muted, autoplayMuted]);

  // Softly verify whether audio frames are actually decoding during unmuted playback
  useEffect(() => {
    if (!isPlaying || effectiveMuted || prefs.volume === 0 || !channel) {
      return undefined;
    }
    const checkTimer = window.setTimeout(() => {
      const video = videoRef.current as VideoElementWithAudioMetrics | null;
      if (!video || video.paused || video.muted) {
        return;
      }
      if (video.mozHasAudio === false) {
        setAudioHint('No audio track detected in this stream.');
        return;
      }
      if (
        typeof video.webkitAudioDecodedByteCount === 'number' &&
        video.webkitAudioDecodedByteCount === 0 &&
        video.currentTime > 2.5
      ) {
        setAudioHint('Audio could not be decoded for this stream.');
      }
    }, 3500);
    return () => {
      window.clearTimeout(checkTimer);
    };
  }, [isPlaying, effectiveMuted, prefs.volume, channel]);

  // Track Fullscreen & PiP DOM events
  useEffect(() => {
    const handleFullscreenChange = () => {
      const active = document.fullscreenElement === containerRef.current;
      setIsFullscreen(active);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const handleEnterPip = () => setIsPip(true);
    const handleLeavePip = () => setIsPip(false);
    video.addEventListener('enterpictureinpicture', handleEnterPip);
    video.addEventListener('leavepictureinpicture', handleLeavePip);
    return () => {
      video.removeEventListener('enterpictureinpicture', handleEnterPip);
      video.removeEventListener('leavepictureinpicture', handleLeavePip);
    };
  }, []);

  // Core HLS lifecycle (hls.js with low-latency live config + Safari native fallback)
  useEffect(() => {
    const video = videoRef.current;
    let disposed = false;

    setQualityLevels([]);
    setSelectedQuality(-1);
    setActiveHeight(0);
    setSubtitleTracks([]);
    setSelectedSubtitle(-1);
    setAudioTracks([]);
    setSelectedAudio(-1);
    setIsLive(false);
    setBehindLive(false);
    setCurrentTime(0);
    setDuration(NaN);
    setSeekBounds(null);
    setBufferedPct(0);
    setIsPlaying(false);
    setAutoplayMuted(false);
    setAudioHint(null);
    setErrorState(null);
    isNativeHlsRef.current = false;
    hasRenderedFrameRef.current = false;

    let consecutiveFragErrors = 0;
    let startupStallTimer: number | null = null;
    const clearStartupStallTimer = () => {
      if (startupStallTimer !== null) {
        window.clearTimeout(startupStallTimer);
        startupStallTimer = null;
      }
    };
    let armStartupStallTimer = () => {};

    if (!channel || !video) {
      setPlayerStatus('idle');
      return;
    }

    // Always re-apply desired volume and mute right before loading a new stream
    video.volume = prefsRef.current.volume;
    video.muted = prefsRef.current.muted;

    setPlayerStatus('loading');
    const streamUrl = resolveStreamUrl(channel, effectiveUseProxy);

    const attemptPlay = () => {
      if (disposed) {
        return;
      }
      video.volume = prefsRef.current.volume;
      video.muted = prefsRef.current.muted;
      void video.play().catch((err: unknown) => {
        if (disposed) {
          return;
        }
        const errName =
          err && typeof err === 'object' && 'name' in err
            ? String((err as { name: unknown }).name)
            : '';
        if (errName === 'NotAllowedError') {
          clearStartupStallTimer();
        }
        // Browser autoplay gate: start video muted in real time and offer a clear Unmute button
        if (errName === 'NotAllowedError' && !prefsRef.current.muted) {
          video.muted = true;
          setAutoplayMuted(true);
          void video.play().catch(() => {
            clearStartupStallTimer();
            // Keep ready state if browser blocks even muted playback
          });
        }
      });
    };

    const syncTimelineMetrics = () => {
      if (disposed) {
        return;
      }
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      if (cur > 0) {
        hasRenderedFrameRef.current = true;
        consecutiveFragErrors = 0;
        clearStartupStallTimer();
      }
      const dur = video.duration;

      if (dur === Infinity) {
        setIsLive((prev) => (prev ? prev : true));
      }

      const bounds: SeekBounds | null =
        Number.isFinite(dur) && dur > 0
          ? { min: 0, max: dur }
          : video.seekable && video.seekable.length > 0
            ? {
                min: video.seekable.start(0),
                max: video.seekable.end(video.seekable.length - 1),
              }
            : null;

      setSeekBounds((prev) => {
        if (!bounds && !prev) return prev;
        if (
          bounds &&
          prev &&
          Math.abs(prev.min - bounds.min) < 0.25 &&
          Math.abs(prev.max - bounds.max) < 0.25
        ) {
          return prev;
        }
        return bounds;
      });

      setDuration((prev) => {
        if (Number.isNaN(prev) && Number.isNaN(dur)) return prev;
        if (prev === dur) return prev;
        return dur;
      });

      // Avoid churning React state 4x/sec during live playback when no scrub bar is shown
      const isFiniteVod = Number.isFinite(dur) && dur > 0;
      if (isFiniteVod) {
        setCurrentTime((prev) => (Math.abs(prev - cur) < 0.2 ? prev : cur));
        if (bounds && bounds.max > bounds.min && video.buffered && video.buffered.length > 0) {
          const bufEnd = video.buffered.end(video.buffered.length - 1);
          const pct = Math.min(
            100,
            Math.max(0, ((bufEnd - bounds.min) / (bounds.max - bounds.min)) * 100),
          );
          setBufferedPct((prev) => (Math.abs(prev - pct) < 0.5 ? prev : pct));
        } else {
          setBufferedPct((prev) => (prev === 0 ? prev : 0));
        }
      }

      const hls = hlsRef.current;
      if (hls && Number.isFinite(hls.liveSyncPosition) && hls.liveSyncPosition !== null) {
        const nextBehind = hls.liveSyncPosition - cur > 20;
        setBehindLive((prev) => (prev === nextBehind ? prev : nextBehind));
      } else {
        setBehindLive((prev) => (prev ? false : prev));
      }

      if (video.videoHeight > 0) {
        setActiveHeight((prev) => (prev > 0 ? prev : video.videoHeight));
      }
    };

    const onPlay = () => {
      if (disposed) return;
      setIsPlaying(true);
      setPlayerStatus('playing');
      armStartupStallTimer();
    };
    const onPlaying = () => {
      if (disposed) return;
      hasRenderedFrameRef.current = true;
      consecutiveFragErrors = 0;
      clearStartupStallTimer();
      setIsPlaying(true);
      setPlayerStatus('playing');
      onStreamHealthRef.current?.(channel.url, 'ok');
    };
    const onPause = () => {
      if (disposed) return;
      clearStartupStallTimer();
      setIsPlaying(false);
      setPlayerStatus((prev) => (prev === 'error' ? prev : 'ready'));
    };
    const onWaiting = () => {
      if (disposed) return;
      setPlayerStatus((prev) => (prev === 'error' ? prev : 'buffering'));
    };
    const onCanPlay = () => {
      if (disposed) return;
      setPlayerStatus((prev) =>
        prev === 'loading' || prev === 'buffering' ? 'ready' : prev,
      );
      syncTimelineMetrics();
    };
    const onResize = () => {
      if (disposed) return;
      if (video.videoHeight > 0 && selectedQualityRef.current === -1) {
        setActiveHeight(video.videoHeight);
      }
    };

    video.addEventListener('play', onPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('loadedmetadata', syncTimelineMetrics);
    video.addEventListener('durationchange', syncTimelineMetrics);
    video.addEventListener('timeupdate', syncTimelineMetrics);
    video.addEventListener('progress', syncTimelineMetrics);
    video.addEventListener('resize', onResize);

    if (Hls.isSupported()) {
      const hls = new Hls({
        ...buildSmoothHlsConfig(),
        xhrSetup: (xhr, url) => {
          if (shouldAttachSidecarAuth(url)) {
            const token = getApiAuthHeaders()['X-FreeDish-Token'];
            if (token) {
              xhr.setRequestHeader('X-FreeDish-Token', token);
            }
          }
        },
        fetchSetup: (context, initParams) => {
          if (shouldAttachSidecarAuth(context.url)) {
            const headers = new Headers(
              (initParams as RequestInit | undefined)?.headers,
            );
            const token = getApiAuthHeaders()['X-FreeDish-Token'];
            if (token) {
              headers.set('X-FreeDish-Token', token);
            }
            return new Request(context.url, {
              ...(initParams as RequestInit),
              headers,
            });
          }
          return new Request(context.url, initParams as RequestInit);
        },
      });
      hlsRef.current = hls;
      let mediaRecoveryAttempted = false;
      let networkRetryCount = 0;
      let stallCount = 0;

      const triggerStallFailure = (
        health: StreamHealthStatus,
        message: string,
      ) => {
        if (disposed || hlsRef.current !== hls) {
          return;
        }
        clearStartupStallTimer();
        hls.destroy();
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
        onStreamHealthRef.current?.(channel.url, health);
        setPlayerStatus('error');
        setErrorState({
          code: 'STREAM_STALLED',
          title: 'Stream Unavailable',
          message,
        });
      };

      armStartupStallTimer = () => {
        if (
          disposed ||
          hasRenderedFrameRef.current ||
          video.paused ||
          hlsRef.current !== hls ||
          startupStallTimer !== null
        ) {
          return;
        }
        startupStallTimer = window.setTimeout(() => {
          startupStallTimer = null;
          if (
            disposed ||
            hasRenderedFrameRef.current ||
            video.paused ||
            hlsRef.current !== hls
          ) {
            return;
          }
          if (video.readyState < 2 && video.buffered.length === 0) {
            triggerStallFailure(
              'timeout',
              'This stream stalled during startup without delivering playable video frames. Retry or switch channels.',
            );
          }
        }, STARTUP_STALL_TIMEOUT_MS);
      };

      const selectOptimalAudio = (tracks: readonly MediaPlaylist[]) => {
        if (tracks.length === 0) {
          setAudioTracks([]);
          setSelectedAudio(-1);
          return;
        }
        setAudioTracks(mapMediaTracks(tracks, 'Audio'));
        const bestIdx = pickBestAudioTrackIndex(
          tracks,
          isAudioCodecSupported,
          hls.audioTrack,
        );
        if (bestIdx >= 0 && bestIdx !== hls.audioTrack) {
          hls.audioTrack = bestIdx;
        }
        setSelectedAudio(bestIdx);
      };

      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        if (disposed || hlsRef.current !== hls) return;
        hls.loadSource(streamUrl);
      });

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data: ManifestParsedData) => {
        if (disposed || hlsRef.current !== hls) return;
        const opts = buildQualityOptions(data.levels ?? hls.levels);
        setQualityLevels(opts);
        setSelectedQuality(-1);

        // Start captions cleanly OFF so display always matches the CC selector
        hls.subtitleDisplay = false;
        hls.subtitleTrack = -1;
        setSubtitleTracks(
          hls.subtitleTracks && hls.subtitleTracks.length > 0
            ? mapMediaTracks(hls.subtitleTracks, 'Captions')
            : [],
        );
        setSelectedSubtitle(-1);

        if (hls.audioTracks && hls.audioTracks.length > 0) {
          selectOptimalAudio(hls.audioTracks);
        }

        setPlayerStatus('ready');
        attemptPlay();
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data: LevelSwitchedData) => {
        if (disposed || hlsRef.current !== hls) return;
        const level = hls.levels[data.level];
        if (level && Number.isFinite(level.height) && level.height > 0) {
          setActiveHeight(level.height);
        } else if (video.videoHeight > 0) {
          setActiveHeight(video.videoHeight);
        }
      });

      hls.on(Hls.Events.LEVEL_LOADED, (_event, data: LevelLoadedData) => {
        if (disposed || hlsRef.current !== hls) return;
        setIsLive(Boolean(data.details?.live));
        syncTimelineMetrics();
      });

      hls.on(
        Hls.Events.SUBTITLE_TRACKS_UPDATED,
        (_event, data: SubtitleTracksUpdatedData) => {
          if (disposed || hlsRef.current !== hls) return;
          const tracks = data.subtitleTracks ?? hls.subtitleTracks ?? [];
          setSubtitleTracks(mapMediaTracks(tracks, 'Captions'));
          if (hls.subtitleDisplay === false) {
            setSelectedSubtitle(-1);
          } else {
            setSelectedSubtitle(hls.subtitleTrack);
          }
        },
      );

      hls.on(
        Hls.Events.SUBTITLE_TRACK_SWITCH,
        (_event, data: SubtitleTrackSwitchData) => {
          if (disposed || hlsRef.current !== hls) return;
          setSelectedSubtitle(hls.subtitleDisplay === false ? -1 : data.id);
        },
      );

      hls.on(
        Hls.Events.AUDIO_TRACKS_UPDATED,
        (_event, data: AudioTracksUpdatedData) => {
          if (disposed || hlsRef.current !== hls) return;
          selectOptimalAudio(data.audioTracks ?? hls.audioTracks ?? []);
        },
      );

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (disposed || hlsRef.current !== hls) return;
        consecutiveFragErrors = 0;
        clearStartupStallTimer();
      });

      hls.on(Hls.Events.ERROR, (_event, data: ErrorData) => {
        if (disposed || hlsRef.current !== hls) {
          return;
        }

        // Smooth non-fatal buffer stall & transient fragment recovery (YouTube-like live stability)
        if (!data.fatal) {
          const isFragFailure =
            data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR ||
            data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT ||
            data.details === Hls.ErrorDetails.FRAG_PARSING_ERROR;

          if (isFragFailure && video.buffered.length === 0) {
            consecutiveFragErrors += 1;
            if (consecutiveFragErrors >= MAX_CONSECUTIVE_EMPTY_FRAG_ERRORS) {
              triggerStallFailure(
                'dead',
                'This stream failed repeatedly while loading initial video segments. Retry or switch channels.',
              );
              return;
            }
          }

          if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
            stallCount += 1;
            if (stallCount >= 2 && hls.autoLevelEnabled && hls.currentLevel > 0) {
              hls.nextAutoLevel = Math.max(0, hls.currentLevel - 1);
            }
          } else if (
            data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR ||
            data.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT
          ) {
            if (networkRetryCount < 2) {
              networkRetryCount += 1;
              hls.startLoad();
            }
          }
          return;
        }

        const levelCodecs = collectLevelCodecs(hls.levels);

        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecoveryAttempted) {
          mediaRecoveryAttempted = true;
          hls.recoverMediaError();
          return;
        }

        const parsedError = extractProxyError(data, levelCodecs);
        const diagnosis = classifyStreamFailure(
          {
            code: parsedError.code,
            message: parsedError.message,
            status: parsedError.status,
            codecs: levelCodecs,
          },
          isVideoCodecSupported,
        );

        // One-shot automatic Proxy <-> Direct recovery on recoverable network/CORS/403 failures
        if (
          diagnosis.canRetryDirect &&
          autoFallbackAttemptedForRef.current !== loadKey
        ) {
          autoFallbackAttemptedForRef.current = loadKey;
          clearStartupStallTimer();
          hls.destroy();
          if (hlsRef.current === hls) {
            hlsRef.current = null;
          }
          setTransportOverride({ key: loadKey, useProxy: !effectiveUseProxy });
          return;
        }

        hls.destroy();
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
        clearStartupStallTimer();

        const healthStatus: StreamHealthStatus =
          parsedError.code === 'CODEC_HEVC_UNSUPPORTED'
            ? 'hevc_only'
            : parsedError.code === 'UPSTREAM_TIMEOUT'
              ? 'timeout'
              : parsedError.code === 'INVALID_STREAM_CONTENT'
                ? 'invalid'
                : 'dead';
        onStreamHealthRef.current?.(channel.url, healthStatus);

        setPlayerStatus('error');
        setErrorState(parsedError);
      });

      hls.attachMedia(video);

      return () => {
        disposed = true;
        clearStartupStallTimer();
        video.removeEventListener('play', onPlay);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('pause', onPause);
        video.removeEventListener('waiting', onWaiting);
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('loadedmetadata', syncTimelineMetrics);
        video.removeEventListener('durationchange', syncTimelineMetrics);
        video.removeEventListener('timeupdate', syncTimelineMetrics);
        video.removeEventListener('progress', syncTimelineMetrics);
        video.removeEventListener('resize', onResize);
        if (hlsRef.current === hls) {
          hlsRef.current = null;
        }
        hls.destroy();
        video.pause();
      };
    }

    // Safari / Native Apple HLS Fallback
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      isNativeHlsRef.current = true;
      setQualityLevels([
        { index: -1, label: 'Auto (Native ABR)', height: 0, bitrate: 0 },
      ]);
      setSelectedQuality(-1);

      const syncNativeTracks = () => {
        if (disposed) return;
        const { options, selected } = readNativeTextTracks(video);
        setSubtitleTracks(options);
        setSelectedSubtitle(selected);
      };

      const onNativeLoadedMetadata = () => {
        if (disposed) return;
        syncTimelineMetrics();
        syncNativeTracks();
        if (video.videoHeight > 0) {
          setActiveHeight(video.videoHeight);
        }
        setPlayerStatus('ready');
        attemptPlay();
      };

      const onNativeError = () => {
        if (disposed) return;
        setPlayerStatus('error');
        setErrorState({
          code: 'NATIVE_HLS_ERROR',
          title: 'Stream Unavailable',
          message:
            'Native HLS playback failed for this stream. Try retrying or toggling Proxy/Direct.',
        });
      };

      video.addEventListener('loadedmetadata', onNativeLoadedMetadata);
      video.addEventListener('error', onNativeError);
      video.textTracks.addEventListener('addtrack', syncNativeTracks);
      video.textTracks.addEventListener('removetrack', syncNativeTracks);
      video.textTracks.addEventListener('change', syncNativeTracks);

      video.src = streamUrl;

      return () => {
        disposed = true;
        clearStartupStallTimer();
        video.removeEventListener('play', onPlay);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('pause', onPause);
        video.removeEventListener('waiting', onWaiting);
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('loadedmetadata', syncTimelineMetrics);
        video.removeEventListener('durationchange', syncTimelineMetrics);
        video.removeEventListener('timeupdate', syncTimelineMetrics);
        video.removeEventListener('progress', syncTimelineMetrics);
        video.removeEventListener('resize', onResize);
        video.removeEventListener('loadedmetadata', onNativeLoadedMetadata);
        video.removeEventListener('error', onNativeError);
        video.textTracks.removeEventListener('addtrack', syncNativeTracks);
        video.textTracks.removeEventListener('removetrack', syncNativeTracks);
        video.textTracks.removeEventListener('change', syncNativeTracks);
        video.pause();
        video.removeAttribute('src');
        video.load();
      };
    }

    setPlayerStatus('error');
    setErrorState({
      code: 'HLS_UNSUPPORTED',
      title: 'Playback Not Supported',
      message: 'This browser does not support HLS video playback via MSE or native streaming.',
    });

    return () => {
      disposed = true;
      video.removeEventListener('play', onPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('loadedmetadata', syncTimelineMetrics);
      video.removeEventListener('durationchange', syncTimelineMetrics);
      video.removeEventListener('timeupdate', syncTimelineMetrics);
      video.removeEventListener('progress', syncTimelineMetrics);
      video.removeEventListener('resize', onResize);
    };
  }, [channel, effectiveUseProxy, loadKey, reloadNonce]);

  const selectedQualityRef = useRef<number>(selectedQuality);
  selectedQualityRef.current = selectedQuality;

  // Derived seekable window (> 10s span) and whether timeline bar should be visible
  const isSeekable =
    seekBounds !== null &&
    Number.isFinite(seekBounds.max - seekBounds.min) &&
    seekBounds.max - seekBounds.min > 10;
  const isStreamLive = isLive || (!isSeekable && duration === Infinity);
  const showTimelineBar = shouldShowTimelineSlider(isStreamLive, isSeekable);

  // Action Handlers
  const handleUnmuteClick = useCallback(() => {
    const video = videoRef.current;
    const nextVolume = prefs.volume === 0 ? 0.85 : prefs.volume;
    setAutoplayMuted(false);
    setAudioHint(null);
    onUpdatePrefs({ muted: false, volume: nextVolume });
    if (video) {
      video.muted = false;
      video.volume = nextVolume;
      if (video.paused) {
        void video.play().catch(() => {});
      }
    }
  }, [prefs.volume, onUpdatePrefs]);

  const handlePlayPause = useCallback(() => {
    const video = videoRef.current;
    if (!video || !channel) {
      return;
    }
    if (video.paused || video.ended) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [channel]);

  const handleToggleMute = useCallback(() => {
    setAudioHint(null);
    if (autoplayMuted || prefs.muted || prefs.volume === 0) {
      const nextVolume = prefs.volume === 0 ? 0.85 : prefs.volume;
      setAutoplayMuted(false);
      onUpdatePrefs({
        muted: false,
        volume: nextVolume,
      });
      const video = videoRef.current;
      if (video) {
        video.muted = false;
        video.volume = nextVolume;
      }
    } else {
      onUpdatePrefs({ muted: true });
    }
  }, [autoplayMuted, prefs.muted, prefs.volume, onUpdatePrefs]);

  const handleVolumeChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(event.target.value);
    if (!Number.isFinite(val)) return;
    setAutoplayMuted(false);
    setAudioHint(null);
    onUpdatePrefs({
      volume: val,
      muted: val === 0,
    });
  };

  const handleSeek = (event: React.ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current;
    if (!video || !showTimelineBar || !seekBounds) {
      return;
    }
    const target = Number(event.target.value);
    if (Number.isFinite(target)) {
      const clamped = Math.min(seekBounds.max, Math.max(seekBounds.min, target));
      video.currentTime = clamped;
      setCurrentTime(clamped);
    }
  };

  const handleSeekRelative = useCallback(
    (deltaSeconds: number) => {
      const video = videoRef.current;
      if (!video || !showTimelineBar || !seekBounds) {
        return;
      }
      const nextTime = Math.min(
        seekBounds.max,
        Math.max(seekBounds.min, video.currentTime + deltaSeconds),
      );
      video.currentTime = nextTime;
      setCurrentTime(nextTime);
    },
    [showTimelineBar, seekBounds],
  );

  const handleGoLive = () => {
    const video = videoRef.current;
    const hls = hlsRef.current;
    if (!video) return;
    if (hls && Number.isFinite(hls.liveSyncPosition) && hls.liveSyncPosition !== null) {
      video.currentTime = hls.liveSyncPosition;
    } else if (seekBounds) {
      video.currentTime = seekBounds.max;
    }
    void video.play().catch(() => {});
  };

  const handleQualityChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const nextIndex = Number(event.target.value);
    setSelectedQuality(nextIndex);
    const hls = hlsRef.current;
    if (hls) {
      hls.currentLevel = nextIndex;
      if (nextIndex >= 0 && hls.levels[nextIndex]?.height) {
        setActiveHeight(hls.levels[nextIndex].height);
      }
    }
  };

  const applySubtitleTrack = useCallback((trackId: number) => {
    setSelectedSubtitle(trackId);
    if (trackId >= 0) {
      lastSubtitleRef.current = trackId;
    }
    const hls = hlsRef.current;
    if (hls) {
      hls.subtitleDisplay = trackId >= 0;
      hls.subtitleTrack = trackId;
      return;
    }
    const video = videoRef.current;
    if (isNativeHlsRef.current && video) {
      const tracks = video.textTracks;
      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (track.kind === 'subtitles' || track.kind === 'captions') {
          track.mode = i === trackId ? 'showing' : 'disabled';
        }
      }
    }
  }, []);

  const handleSubtitleChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    applySubtitleTrack(Number(event.target.value));
  };

  const handleToggleCaptionsShortcut = useCallback(() => {
    if (subtitleTracks.length === 0) {
      return;
    }
    if (selectedSubtitle >= 0) {
      applySubtitleTrack(-1);
    } else {
      const preferred = subtitleTracks.find((t) => t.id === lastSubtitleRef.current);
      applySubtitleTrack(preferred ? preferred.id : subtitleTracks[0].id);
    }
  }, [subtitleTracks, selectedSubtitle, applySubtitleTrack]);

  const handleAudioTrackChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const nextId = Number(event.target.value);
    setSelectedAudio(nextId);
    setAudioHint(null);
    const hls = hlsRef.current;
    if (hls) {
      hls.audioTrack = nextId;
    }
  };

  const handleToggleTheater = useCallback(() => {
    onUpdatePrefs({ theater: !prefs.theater });
  }, [prefs.theater, onUpdatePrefs]);

  const handleTogglePip = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !pipSupported) {
      return;
    }
    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
      } else if (typeof video.requestPictureInPicture === 'function') {
        await video.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP gesture/permission errors cleanly
    }
  }, [pipSupported]);

  const handleToggleFullscreen = useCallback(async () => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (typeof container.requestFullscreen === 'function') {
        await container.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial cleanly
    }
  }, []);

  // Global keyboard shortcuts (non-intrusive: skips inputs, selects, open dialogs, modifiers)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (document.querySelector('dialog[open]')) {
        return;
      }
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
      ) {
        return;
      }

      switch (event.key) {
        case ' ':
          if (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement) {
            return;
          }
          event.preventDefault();
          handlePlayPause();
          break;
        case 'k':
        case 'K':
          event.preventDefault();
          handlePlayPause();
          break;
        case 'm':
        case 'M':
          event.preventDefault();
          handleToggleMute();
          break;
        case 'f':
        case 'F':
          event.preventDefault();
          void handleToggleFullscreen();
          break;
        case 't':
        case 'T':
          event.preventDefault();
          handleToggleTheater();
          break;
        case 'p':
        case 'P':
          event.preventDefault();
          void handleTogglePip();
          break;
        case 'c':
        case 'C':
          event.preventDefault();
          handleToggleCaptionsShortcut();
          break;
        case 's':
        case 'S':
          if (channel) {
            event.preventDefault();
            onToggleFavorite(channel.id);
          }
          break;
        case '[':
          if (onPrevChannel) {
            event.preventDefault();
            onPrevChannel();
          }
          break;
        case ']':
          event.preventDefault();
          onNextChannel();
          break;
        case 'ArrowLeft':
          event.preventDefault();
          handleSeekRelative(-10);
          break;
        case 'ArrowRight':
          event.preventDefault();
          handleSeekRelative(10);
          break;
        case 'ArrowUp':
          event.preventDefault();
          setAutoplayMuted(false);
          onUpdatePrefs({
            volume: Math.min(1, Number((prefs.volume + 0.1).toFixed(2))),
            muted: false,
          });
          break;
        case 'ArrowDown':
          event.preventDefault();
          onUpdatePrefs({
            volume: Math.max(0, Number((prefs.volume - 0.1).toFixed(2))),
          });
          break;
        case '?':
          if (onOpenShortcuts) {
            event.preventDefault();
            onOpenShortcuts();
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    handlePlayPause,
    handleToggleMute,
    handleToggleFullscreen,
    handleToggleTheater,
    handleTogglePip,
    handleToggleCaptionsShortcut,
    handleSeekRelative,
    onUpdatePrefs,
    onToggleFavorite,
    channel,
    onPrevChannel,
    onNextChannel,
    prefs.volume,
    onOpenShortcuts,
  ]);

  const effectiveVolume = effectiveMuted ? 0 : prefs.volume;
  const volumeProgressPct = `${Math.round(effectiveVolume * 100)}%`;

  const clampedCurrentTime =
    showTimelineBar && seekBounds
      ? Math.min(seekBounds.max, Math.max(seekBounds.min, currentTime))
      : 0;
  const seekProgressPct =
    showTimelineBar && seekBounds && seekBounds.max > seekBounds.min
      ? `${(((clampedCurrentTime - seekBounds.min) / (seekBounds.max - seekBounds.min)) * 100).toFixed(2)}%`
      : '0%';

  const resolutionReadout =
    selectedQuality === -1
      ? activeHeight > 0
        ? `Auto · ${activeHeight}p`
        : 'Auto'
      : activeHeight > 0
        ? `${activeHeight}p`
        : qualityLevels.find((q) => q.index === selectedQuality)?.label || 'Manual';

  const showLiveDot = Boolean(channel) && isStreamLive;
  const showLogo = Boolean(safeLogoUrl) && !logoFailed;

  return (
    <section
      ref={containerRef}
      className="player-monitor"
      aria-label="Broadcast video player"
    >
      {/* 1. Video Viewport Stage — Immediate Hero Above the Fold */}
      <div className="player-viewport">
        <video
          ref={videoRef}
          className="player-video"
          playsInline
          onClick={() => {
            if (autoplayMuted) {
              handleUnmuteClick();
            } else {
              handlePlayPause();
            }
          }}
        />

        {channel && showSpinner && (playerStatus === 'loading' || playerStatus === 'buffering') ? (
          <div className="player-status-pill" aria-live="polite">
            <span className="signal-spinner" aria-hidden="true" />
            <span>{playerStatus === 'loading' ? 'Loading…' : 'Buffering…'}</span>
          </div>
        ) : null}

        {channel && autoplayMuted && playerStatus !== 'error' ? (
          <button
            type="button"
            className="player-unmute-overlay"
            onClick={handleUnmuteClick}
          >
            <VolumeX size={16} aria-hidden="true" />
            <span>Unmute audio</span>
          </button>
        ) : null}

        {!channel ? (
          <div className="player-overlay-card">
            <div className="player-overlay-icon player-overlay-icon-idle" aria-hidden="true">
              <Tv size={24} />
            </div>
            <h3 className="player-overlay-title">Select a channel to watch</h3>
            <p className="player-overlay-message">
              Pick an Indian Free Dish or international channel from the guide to begin live playback.
            </p>
          </div>
        ) : null}

        {channel && playerStatus === 'error' && errorState ? (
          <div className="player-overlay-card" role="alert">
            <div className="player-overlay-icon" aria-hidden="true">
              <AlertTriangle size={24} />
            </div>
            <span className="player-overlay-code">{errorState.code}</span>
            <h3 className="player-overlay-title">{errorState.title}</h3>
            <p className="player-overlay-message">{errorState.message}</p>
            <div className="player-overlay-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  autoFallbackAttemptedForRef.current = null;
                  setTransportOverride(null);
                  setReloadNonce((n) => n + 1);
                }}
              >
                <RefreshCw size={15} aria-hidden="true" />
                <span>Retry Stream</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setTransportOverride(null);
                  onUpdatePrefs({ useProxy: !prefs.useProxy });
                }}
              >
                <Shield size={15} aria-hidden="true" />
                <span>{prefs.useProxy ? 'Switch to Direct' : 'Use Proxy'}</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(channel.url).catch(() => {});
                  }
                  setCopiedUrl(true);
                  if (copyTimerRef.current !== null) {
                    window.clearTimeout(copyTimerRef.current);
                  }
                  copyTimerRef.current = window.setTimeout(() => {
                    setCopiedUrl(false);
                    copyTimerRef.current = null;
                  }, 2000);
                }}
              >
                {copiedUrl ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Copy size={15} aria-hidden="true" />
                )}
                <span>{copiedUrl ? 'Copied URL' : 'Copy Stream URL'}</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={onNextChannel}
              >
                <ChevronRight size={15} aria-hidden="true" />
                <span>Next Channel</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 2. Calm Control Deck (VOD-only slim seek bar; zero running live bar) */}
      <div className="player-control-deck">
        {showTimelineBar && seekBounds ? (
          <div className="player-timeline-row">
            <div className="timeline-track-wrap">
              <input
                type="range"
                className="timeline-slider"
                aria-label="Seek timeline"
                min={seekBounds.min}
                max={seekBounds.max}
                step={0.5}
                value={clampedCurrentTime}
                onChange={handleSeek}
                aria-valuetext={`${formatTimecode(clampedCurrentTime)} of ${formatTimecode(seekBounds.max)}`}
                style={
                  {
                    '--slider-progress': seekProgressPct,
                    '--buffered-pct': `${bufferedPct.toFixed(2)}%`,
                  } as React.CSSProperties
                }
              />
            </div>

            <span className="timeline-timecode">
              {formatTimecode(clampedCurrentTime)} / {formatTimecode(seekBounds.max)}
            </span>
          </div>
        ) : null}

        <div className="player-controls-row">
          <div className="controls-cluster-left">
            <button
              type="button"
              className="deck-btn deck-btn-primary"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              disabled={!channel}
              onClick={handlePlayPause}
            >
              {isPlaying ? (
                <Pause size={16} aria-hidden="true" />
              ) : (
                <Play size={16} aria-hidden="true" />
              )}
            </button>

            <div className="volume-control-group">
              <button
                type="button"
                className="deck-btn"
                aria-label={effectiveMuted || prefs.volume === 0 ? 'Unmute' : 'Mute'}
                onClick={handleToggleMute}
              >
                {effectiveMuted || prefs.volume === 0 ? (
                  <VolumeX size={16} aria-hidden="true" />
                ) : (
                  <Volume2 size={16} aria-hidden="true" />
                )}
              </button>

              <input
                type="range"
                className="volume-slider"
                min={0}
                max={1}
                step={0.05}
                value={effectiveVolume}
                aria-label="Volume"
                aria-valuetext={`${Math.round(effectiveVolume * 100)}%`}
                onChange={handleVolumeChange}
                style={
                  {
                    '--slider-progress': volumeProgressPct,
                  } as React.CSSProperties
                }
              />
            </div>

            {showLiveDot ? (
              behindLive ? (
                <button
                  type="button"
                  className="go-live-btn"
                  onClick={handleGoLive}
                >
                  <span className="live-dot-sm" aria-hidden="true" />
                  <span>Go Live</span>
                </button>
              ) : (
                <span className="live-inline-indicator" aria-label="Live broadcast">
                  <span className="live-dot-sm" aria-hidden="true" />
                  <span>Live</span>
                </span>
              )
            ) : null}
          </div>

          <div className="controls-cluster-right">
            <div className="deck-select-group">
              <SlidersHorizontal size={14} aria-hidden="true" />
              <label htmlFor={qualitySelectId} className="visually-hidden">
                Video quality
              </label>
              <select
                id={qualitySelectId}
                className="deck-select"
                aria-label="Video quality"
                value={String(selectedQuality)}
                disabled={!channel || qualityLevels.length === 0}
                onChange={handleQualityChange}
              >
                {qualityLevels.length === 0 ? (
                  <option value="-1">Auto (ABR)</option>
                ) : (
                  qualityLevels.map((level) => (
                    <option key={level.index} value={String(level.index)}>
                      {level.label}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="deck-select-group">
              <Captions size={14} aria-hidden="true" />
              <label htmlFor={captionsSelectId} className="visually-hidden">
                Captions
              </label>
              <select
                id={captionsSelectId}
                className="deck-select"
                aria-label="Captions"
                value={String(selectedSubtitle)}
                disabled={!channel || subtitleTracks.length === 0}
                title={
                  subtitleTracks.length === 0
                    ? 'No caption tracks available in this stream'
                    : 'Select caption track'
                }
                onChange={handleSubtitleChange}
              >
                <option value="-1">
                  {subtitleTracks.length === 0 ? 'CC: None' : 'CC: Off'}
                </option>
                {subtitleTracks.map((track) => (
                  <option key={track.id} value={String(track.id)}>
                    {track.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="deck-select-group">
              <Headphones size={14} aria-hidden="true" />
              <label htmlFor={audioSelectId} className="visually-hidden">
                Audio track
              </label>
              <select
                id={audioSelectId}
                className="deck-select"
                aria-label="Audio track"
                value={String(selectedAudio)}
                disabled={!channel || audioTracks.length <= 1}
                title={
                  audioTracks.length <= 1
                    ? 'Single audio track in stream'
                    : 'Select audio language track'
                }
                onChange={handleAudioTrackChange}
              >
                {audioTracks.length === 0 ? (
                  <option value="-1">Audio: Default</option>
                ) : (
                  audioTracks.map((track) => (
                    <option key={track.id} value={String(track.id)}>
                      {track.label}
                    </option>
                  ))
                )}
              </select>
            </div>

            <button
              type="button"
              className="deck-btn"
              aria-pressed={prefs.theater}
              aria-label="Toggle theater mode"
              onClick={handleToggleTheater}
            >
              <RectangleHorizontal size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="deck-btn"
              aria-pressed={isPip}
              aria-label="Toggle Picture-in-Picture"
              disabled={!channel || !pipSupported}
              onClick={() => void handleTogglePip()}
            >
              <PictureInPicture2 size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="deck-btn"
              aria-pressed={isFullscreen}
              aria-label="Toggle fullscreen"
              onClick={() => void handleToggleFullscreen()}
            >
              {isFullscreen ? (
                <Minimize size={16} aria-hidden="true" />
              ) : (
                <Maximize size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* 3. Calm Now Playing Bar (Below Video) */}
      <div className="player-now-playing">
        <div className="telemetry-identity">
          <div
            className="telemetry-avatar"
            data-logo-loaded={logoLoaded ? 'true' : 'false'}
            aria-hidden="true"
          >
            <span className="telemetry-monogram">
              {channel ? computeMonogram(channel.name) : 'TV'}
            </span>
            {showLogo && safeLogoUrl ? (
              <img
                ref={logoImgRef}
                src={safeLogoUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="telemetry-logo-img"
                data-loaded={logoLoaded ? 'true' : 'false'}
                onLoad={(event) => {
                  const img = event.currentTarget;
                  if (isValidLogoImage(img.naturalWidth, img.naturalHeight)) {
                    setLogoLoaded(true);
                  } else {
                    setLogoFailed(true);
                    setLogoLoaded(false);
                  }
                }}
                onError={() => {
                  setLogoFailed(true);
                  setLogoLoaded(false);
                }}
              />
            ) : null}
          </div>

          <div className="telemetry-text">
            <h2 className="telemetry-channel-name">
              {channel ? channel.name : 'No channel selected'}
            </h2>
            <div className="telemetry-meta-row">
              <span className="telemetry-meta">
                {channel
                  ? [
                      channel.country,
                      channel.language,
                      channel.categories[0] ?? 'General',
                      channel.isFreeDishHighlight ? 'Free Dish' : null,
                      resolutionReadout,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : 'Choose a live stream from the channel guide'}
              </span>
              {audioHint ? (
                <span className="telemetry-audio-hint">{audioHint}</span>
              ) : null}
            </div>
          </div>
        </div>

        {channel ? (
          <div className="telemetry-actions">
            <button
              type="button"
              className="quiet-action-btn"
              aria-pressed={prefs.useProxy}
              aria-label={
                prefs.useProxy
                  ? 'Stream routing: Proxy active, switch to Direct'
                  : 'Stream routing: Direct active, switch to Proxy'
              }
              onClick={() => onUpdatePrefs({ useProxy: !prefs.useProxy })}
            >
              <Shield size={14} aria-hidden="true" />
              <span>{prefs.useProxy ? 'Proxy' : 'Direct'}</span>
            </button>

            <button
              type="button"
              className="quiet-action-btn"
              aria-pressed={isFavorite}
              aria-label={
                isFavorite
                  ? `Remove ${channel.name} from favorites`
                  : `Add ${channel.name} to favorites`
              }
              onClick={() => onToggleFavorite(channel.id)}
            >
              <Star
                size={14}
                aria-hidden="true"
                fill={isFavorite ? 'currentColor' : 'none'}
              />
              <span>{isFavorite ? 'Saved' : 'Save'}</span>
            </button>

            <div className="channel-zap-group">
              {onPrevChannel ? (
                <button
                  type="button"
                  className="quiet-action-btn quiet-action-icon"
                  aria-label="Previous channel"
                  onClick={onPrevChannel}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                className="quiet-action-btn"
                aria-label="Next channel"
                onClick={onNextChannel}
              >
                <span>Next</span>
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
