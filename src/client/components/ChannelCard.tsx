import { useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import type { Channel, StreamHealthStatus } from '../../shared/types.js';
import { isSafePublicLogoUrl, isValidLogoImage, splitMatchSegments } from './playerHelpers.js';

export interface ChannelCardProps {
  channel: Channel;
  isActive: boolean;
  isFavorite: boolean;
  healthStatus?: StreamHealthStatus;
  highlightQuery?: string;
  onSelect: (channel: Channel) => void;
  onToggleFavorite: (channelId: string) => void;
}

const MONOGRAM_TONES = [
  '#2d3440',
  '#352e2b',
  '#273432',
  '#332d3b',
  '#2a3038',
  '#383126',
];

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

function getToneIndex(id: string): number {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) {
    sum = (sum + id.charCodeAt(i)) % MONOGRAM_TONES.length;
  }
  return sum;
}

export function ChannelCard({
  channel,
  isActive,
  isFavorite,
  healthStatus,
  highlightQuery = '',
  onSelect,
  onToggleFavorite,
}: ChannelCardProps) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgFailed, setImgFailed] = useState<boolean>(false);
  const [imgLoaded, setImgLoaded] = useState<boolean>(false);

  const safeLogoUrl =
    channel.logo && isSafePublicLogoUrl(channel.logo) ? channel.logo : undefined;

  useEffect(() => {
    setImgFailed(false);
    const img = imgRef.current;
    if (safeLogoUrl && img?.complete && isValidLogoImage(img.naturalWidth, img.naturalHeight)) {
      setImgLoaded(true);
    } else {
      setImgLoaded(false);
    }
  }, [safeLogoUrl]);

  const monogram = computeMonogram(channel.name);
  const toneStyle = { backgroundColor: MONOGRAM_TONES[getToneIndex(channel.id)] };
  const primaryCategory = channel.categories[0] ?? 'General';
  const showLogo = Boolean(safeLogoUrl) && !imgFailed;
  const nameSegments = splitMatchSegments(channel.name, highlightQuery);

  const metaParts = [
    channel.country,
    channel.language,
    channel.qualityBadge ?? null,
    channel.sourceType === 'imported' ? 'Imported' : null,
  ].filter(Boolean);

  return (
    <li className="channel-card-item">
      <div className="channel-card" data-active={isActive ? 'true' : 'false'}>
        <button
          type="button"
          className="channel-card-main"
          onClick={() => onSelect(channel)}
          aria-current={isActive ? 'true' : undefined}
        >
          <div
            className="channel-avatar"
            data-logo-loaded={imgLoaded ? 'true' : 'false'}
            aria-hidden="true"
          >
            <span className="channel-monogram" style={toneStyle}>
              {monogram}
            </span>
            {showLogo && safeLogoUrl ? (
              <img
                ref={imgRef}
                src={safeLogoUrl}
                alt=""
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                className="channel-logo-img"
                data-loaded={imgLoaded ? 'true' : 'false'}
                onLoad={(event) => {
                  const img = event.currentTarget;
                  if (isValidLogoImage(img.naturalWidth, img.naturalHeight)) {
                    setImgLoaded(true);
                  } else {
                    setImgFailed(true);
                    setImgLoaded(false);
                  }
                }}
                onError={() => {
                  setImgFailed(true);
                  setImgLoaded(false);
                }}
              />
            ) : null}
          </div>

          <div className="channel-card-info">
            <div className="channel-name-row">
              {isActive ? (
                <span className="active-live-dot" aria-hidden="true" />
              ) : null}
              <span className="channel-name">
                {nameSegments.map((seg, idx) =>
                  seg.match ? (
                    <mark key={idx} className="search-match-mark">
                      {seg.text}
                    </mark>
                  ) : (
                    <span key={idx}>{seg.text}</span>
                  ),
                )}
              </span>
              {healthStatus === 'dead' || healthStatus === 'timeout' || healthStatus === 'invalid' ? (
                <span className="channel-health-badge" data-status="offline">
                  Offline
                </span>
              ) : healthStatus === 'hevc_only' ? (
                <span className="channel-health-badge" data-status="hevc">
                  HEVC
                </span>
              ) : null}
            </div>

            <span className="channel-meta">
              {metaParts.join(' · ')}
              {channel.isFreeDishHighlight ? (
                <span className="meta-freedish-tag"> · Free Dish</span>
              ) : (
                ` · ${primaryCategory}`
              )}
            </span>
          </div>
        </button>

        <button
          type="button"
          className="channel-fav-btn"
          aria-pressed={isFavorite}
          aria-label={
            isFavorite
              ? `Remove ${channel.name} from favorites`
              : `Add ${channel.name} to favorites`
          }
          onClick={() => onToggleFavorite(channel.id)}
        >
          <Star
            size={15}
            aria-hidden="true"
            fill={isFavorite ? 'currentColor' : 'none'}
          />
        </button>
      </div>
    </li>
  );
}
