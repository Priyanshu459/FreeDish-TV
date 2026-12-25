export type ChannelSourceType = 'freedish' | 'international' | 'imported';

export interface Channel {
  id: string;
  name: string;
  rawName: string;
  url: string;
  logo?: string;
  tvgId?: string;
  categories: string[];
  country: string;
  language: string;
  qualityBadge?: string;
  sourceType: ChannelSourceType;
  playlistId?: string;
  httpUserAgent?: string;
  httpReferrer?: string;
  isFreeDishHighlight?: boolean;
}

export interface ImportedPlaylist {
  id: string;
  name: string;
  sourceKind: 'url' | 'file' | 'text';
  sourceUrl?: string;
  rawContent: string;
  channelCount: number;
  updatedAt: string;
}

export interface CatalogResponse {
  channels: Channel[];
  meta: {
    fetchedAt: string;
    usedFallback: boolean;
    sources: Array<{
      id: string;
      label: string;
      status: 'live' | 'cached' | 'fallback';
      count: number;
    }>;
  };
}

export type ScopeTab = 'all' | 'freedish' | 'international' | 'favorites' | 'imported';

export interface CatalogFilterState {
  query: string;
  scope: ScopeTab;
  category: string;
  country: string;
  language: string;
}

export interface CatalogFacets {
  categories: string[];
  countries: string[];
  languages: string[];
}

export interface ProxyErrorBody {
  error: {
    code:
      | 'MISSING_URL'
      | 'INVALID_URL'
      | 'UNSUPPORTED_SCHEME'
      | 'SSRF_BLOCKED'
      | 'REDIRECT_LIMIT'
      | 'UPSTREAM_TIMEOUT'
      | 'UPSTREAM_HTTP_ERROR'
      | 'INVALID_STREAM_CONTENT'
      | 'PAYLOAD_TOO_LARGE'
      | 'UPSTREAM_NETWORK_ERROR';
    message: string;
    upstreamStatus?: number;
  };
}

export interface QualityLevelOption {
  index: number;
  label: string;
  height: number;
  bitrate: number;
}

export interface MediaTrackOption {
  id: number;
  label: string;
  lang?: string;
}

export type StreamHealthStatus =
  | 'ok'
  | 'dead'
  | 'timeout'
  | 'hevc_only'
  | 'invalid'
  | 'blocked';

export interface StreamHealthResult {
  url: string;
  status: StreamHealthStatus;
  httpStatus?: number;
  codecs?: string;
  detail?: string;
  checkedAt: string;
}

export interface StreamCheckResponse {
  results: StreamHealthResult[];
}
