import { useEffect, useId, useRef, useState } from 'react';
import type React from 'react';
import {
  AlertCircle,
  FileUp,
  Link2,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { ImportedPlaylist, ProxyErrorBody } from '../../shared/types.js';
import { parseM3U } from '../../shared/m3uParser.js';
import type { UseAppStateReturn } from '../state/useAppState.js';
import { getApiAuthHeaders, resolveApiUrl } from '../api/baseUrl.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export interface PlaylistImportDialogProps {
  open: boolean;
  onClose: () => void;
  playlists: ImportedPlaylist[];
  onAddPlaylist: UseAppStateReturn['addImportedPlaylist'];
  onUpdatePlaylist: UseAppStateReturn['updateImportedPlaylist'];
  onRemovePlaylist: UseAppStateReturn['removeImportedPlaylist'];
  onSwitchToImported: () => void;
}

type ImportMode = 'url' | 'text';

interface PlaylistFetchSuccess {
  name?: string;
  sourceUrl: string;
  rawContent: string;
  channels: unknown[];
}

function isOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

function derivePlaylistNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      return last.replace(/\.(m3u8?|txt)$/i, '') || parsed.hostname;
    }
    return parsed.hostname;
  } catch {
    return 'Remote Playlist';
  }
}

export function PlaylistImportDialog({
  open,
  onClose,
  playlists,
  onAddPlaylist,
  onUpdatePlaylist,
  onRemovePlaylist,
  onSwitchToImported,
}: PlaylistImportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const urlNameId = useId();
  const urlInputId = useId();
  const textNameId = useId();
  const fileInputId = useId();
  const textAreaId = useId();
  const editNameId = useId();
  const editContentId = useId();

  const [mode, setMode] = useState<ImportMode>('url');
  const [urlName, setUrlName] = useState<string>('');
  const [urlValue, setUrlValue] = useState<string>('');
  const [textName, setTextName] = useState<string>('');
  const [textContent, setTextContent] = useState<string>('');
  const [sourceKind, setSourceKind] = useState<'text' | 'file'>('text');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Inline edit state for existing saved playlists
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editContent, setEditContent] = useState<string>('');
  const [editError, setEditError] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setErrorMessage(null);
      setEditError(null);
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Light-dismiss fallback for browsers without native `closedby="any"`
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) {
      return;
    }
    let pressedOutside = false;
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = isOutsideDialog(event, dialog);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutsideDialog(event, dialog)) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const handleNativeClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    setEditingId(null);
    setEditError(null);
    onClose();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMessage('Playlist file exceeds the 5 MB size limit.');
      event.target.value = '';
      return;
    }
    try {
      const content = await file.text();
      setTextContent(content);
      setSourceKind('file');
      if (!textName.trim()) {
        setTextName(file.name.replace(/\.(m3u8?|txt)$/i, '') || 'Uploaded Playlist');
      }
      setErrorMessage(null);
    } catch {
      setErrorMessage('Could not read the selected playlist file.');
    }
  };

  const handleImportUrl = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedUrl = urlValue.trim();
    if (!trimmedUrl) {
      setErrorMessage('Please enter an HTTP or HTTPS M3U/M3U8 playlist URL.');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(resolveApiUrl('/api/playlists/fetch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({
          url: trimmedUrl,
          ...(urlName.trim() ? { name: urlName.trim() } : {}),
        }),
      });

      if (!response.ok) {
        let message = `Failed to fetch playlist (HTTP ${response.status}).`;
        try {
          const errBody = (await response.json()) as Partial<ProxyErrorBody>;
          if (errBody.error?.message) {
            message = errBody.error.message;
          }
        } catch {
          // Keep status message
        }
        setErrorMessage(message);
        setIsSubmitting(false);
        return;
      }

      const data = (await response.json()) as PlaylistFetchSuccess;
      const parsed = parseM3U(data.rawContent, { sourceType: 'imported' });
      if (parsed.channels.length === 0) {
        setErrorMessage(
          'The fetched playlist did not contain any valid HTTP/HTTPS stream URLs.',
        );
        setIsSubmitting(false);
        return;
      }

      const finalName =
        urlName.trim() ||
        data.name?.trim() ||
        derivePlaylistNameFromUrl(data.sourceUrl || trimmedUrl);

      onAddPlaylist({
        name: finalName,
        sourceKind: 'url',
        sourceUrl: data.sourceUrl || trimmedUrl,
        rawContent: data.rawContent,
      });

      setUrlName('');
      setUrlValue('');
      setIsSubmitting(false);
      onSwitchToImported();
      onClose();
    } catch {
      setErrorMessage('Network error while fetching the remote playlist.');
      setIsSubmitting(false);
    }
  };

  const handleImportText = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedContent = textContent.trim();
    if (!trimmedContent) {
      setErrorMessage('Paste M3U/M3U8 playlist content or upload a playlist file.');
      return;
    }

    const parsed = parseM3U(trimmedContent, { sourceType: 'imported' });
    if (parsed.channels.length === 0) {
      setErrorMessage(
        'No valid HTTP or HTTPS stream URLs were found in this M3U playlist.',
      );
      return;
    }

    const finalName =
      textName.trim() ||
      (sourceKind === 'file' ? 'Uploaded Playlist' : 'Custom M3U Playlist');

    onAddPlaylist({
      name: finalName,
      sourceKind,
      rawContent: trimmedContent,
    });

    setTextName('');
    setTextContent('');
    setSourceKind('text');
    setErrorMessage(null);
    onSwitchToImported();
    onClose();
  };

  const startEditing = (playlist: ImportedPlaylist) => {
    setEditingId(playlist.id);
    setEditName(playlist.name);
    setEditContent(playlist.rawContent);
    setEditError(null);
  };

  const handleSaveEdit = (playlistId: string) => {
    const trimmedContent = editContent.trim();
    if (!trimmedContent) {
      setEditError('Playlist content cannot be empty.');
      return;
    }
    const parsed = parseM3U(trimmedContent, {
      sourceType: 'imported',
      playlistId,
    });
    if (parsed.channels.length === 0) {
      setEditError('Playlist must contain at least one valid HTTP/HTTPS stream URL.');
      return;
    }
    onUpdatePlaylist(playlistId, {
      name: editName.trim() || 'Custom Playlist',
      rawContent: trimmedContent,
    });
    setEditingId(null);
    setEditError(null);
  };

  const handleRefreshUrlPlaylist = async (playlist: ImportedPlaylist) => {
    if (!playlist.sourceUrl) {
      return;
    }
    setRefreshingId(playlist.id);
    setEditError(null);
    try {
      const response = await fetch(resolveApiUrl('/api/playlists/fetch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getApiAuthHeaders() },
        body: JSON.stringify({ url: playlist.sourceUrl, name: playlist.name }),
      });
      if (!response.ok) {
        let message = `Could not refresh playlist (HTTP ${response.status}).`;
        try {
          const errBody = (await response.json()) as Partial<ProxyErrorBody>;
          if (errBody.error?.message) {
            message = errBody.error.message;
          }
        } catch {
          // Ignore parse error
        }
        setEditError(message);
        setRefreshingId(null);
        return;
      }
      const data = (await response.json()) as PlaylistFetchSuccess;
      onUpdatePlaylist(playlist.id, {
        rawContent: data.rawContent,
        sourceUrl: data.sourceUrl || playlist.sourceUrl,
      });
      setRefreshingId(null);
    } catch {
      setEditError('Network error while refreshing playlist.');
      setRefreshingId(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="broadcast-dialog"
      aria-labelledby={titleId}
      onClose={handleNativeClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <h2 id={titleId} className="dialog-title">
          Import &amp; Manage M3U Playlists
        </h2>
        <button
          type="button"
          className="btn-ghost btn-icon-only"
          aria-label="Close playlist dialog"
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body">
        <div className="import-mode-tabs" role="group" aria-label="Import method">
          <button
            type="button"
            className="scope-tab"
            aria-pressed={mode === 'url'}
            onClick={() => {
              setMode('url');
              setErrorMessage(null);
            }}
          >
            <Link2 size={15} aria-hidden="true" />
            <span>Import from URL</span>
          </button>
          <button
            type="button"
            className="scope-tab"
            aria-pressed={mode === 'text'}
            onClick={() => {
              setMode('text');
              setErrorMessage(null);
            }}
          >
            <FileUp size={15} aria-hidden="true" />
            <span>Paste M3U / Upload File</span>
          </button>
        </div>

        {errorMessage ? (
          <div role="alert" className="dialog-alert">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        ) : null}

        {mode === 'url' ? (
          <form className="import-form" onSubmit={handleImportUrl}>
            <div className="form-field">
              <label htmlFor={urlNameId} className="form-label">
                Playlist Name (optional)
              </label>
              <input
                id={urlNameId}
                type="text"
                className="form-input"
                value={urlName}
                onChange={(event) => setUrlName(event.target.value)}
                placeholder="e.g. Regional News Feed"
              />
            </div>

            <div className="form-field">
              <label htmlFor={urlInputId} className="form-label">
                M3U / M3U8 Playlist URL
              </label>
              <input
                id={urlInputId}
                type="url"
                className="form-input"
                value={urlValue}
                onChange={(event) => setUrlValue(event.target.value)}
                placeholder="https://example.com/playlist.m3u8"
                autoFocus
                required
              />
              <span className="form-hint">
                Fetched securely through the backend proxy with SSRF protection.
              </span>
            </div>

            <div>
              <button
                type="submit"
                className="btn-primary"
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Fetching Playlist...' : 'Import Playlist URL'}
              </button>
            </div>
          </form>
        ) : (
          <form className="import-form" onSubmit={handleImportText}>
            <div className="form-field">
              <label htmlFor={textNameId} className="form-label">
                Playlist Name (optional)
              </label>
              <input
                id={textNameId}
                type="text"
                className="form-input"
                value={textName}
                onChange={(event) => setTextName(event.target.value)}
                placeholder="e.g. My Custom Channels"
              />
            </div>

            <div className="form-field">
              <label htmlFor={fileInputId} className="form-label">
                Upload .m3u or .m3u8 File
              </label>
              <input
                id={fileInputId}
                type="file"
                accept=".m3u,.m3u8,text/plain"
                className="form-file-input"
                onChange={handleFileChange}
              />
            </div>

            <div className="form-field">
              <label htmlFor={textAreaId} className="form-label">
                M3U Playlist Content
              </label>
              <textarea
                id={textAreaId}
                className="form-textarea"
                value={textContent}
                onChange={(event) => {
                  setTextContent(event.target.value);
                  setSourceKind('text');
                }}
                placeholder={'#EXTM3U\n#EXTINF:-1 tvg-language="English" group-title="News",Sample Stream\nhttps://example.com/live/master.m3u8'}
                spellCheck={false}
              />
            </div>

            <div>
              <button type="submit" className="btn-primary">
                Import M3U Content
              </button>
            </div>
          </form>
        )}

        <section className="saved-playlists-section" aria-label="Saved playlists">
          <h3 className="saved-playlists-heading">
            Saved Imported Playlists ({playlists.length})
          </h3>

          {editError ? (
            <div role="alert" className="dialog-alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{editError}</span>
            </div>
          ) : null}

          {playlists.length === 0 ? (
            <p className="form-hint">
              No custom playlists imported yet. Imported playlists are saved locally in your browser.
            </p>
          ) : (
            <ul className="saved-playlists-list">
              {playlists.map((pl) => {
                const isEditing = editingId === pl.id;
                return (
                  <li key={pl.id} className="playlist-row">
                    <div className="playlist-row-main">
                      <div className="playlist-row-meta">
                        <span className="playlist-row-name">{pl.name}</span>
                        <span className="playlist-row-details">
                          {pl.channelCount} {pl.channelCount === 1 ? 'channel' : 'channels'} · {pl.sourceKind.toUpperCase()}
                          {pl.sourceUrl ? ` · ${pl.sourceUrl}` : ''}
                        </span>
                      </div>

                      <div className="playlist-row-actions">
                        {pl.sourceKind === 'url' && pl.sourceUrl ? (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={refreshingId === pl.id}
                            aria-label={`Refresh ${pl.name}`}
                            onClick={() => handleRefreshUrlPlaylist(pl)}
                          >
                            <RefreshCw size={14} aria-hidden="true" />
                            <span>{refreshingId === pl.id ? 'Refreshing...' : 'Refresh'}</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          className="btn-secondary"
                          aria-label={`Edit ${pl.name}`}
                          onClick={() =>
                            isEditing ? setEditingId(null) : startEditing(pl)
                          }
                        >
                          <Pencil size={14} aria-hidden="true" />
                          <span>{isEditing ? 'Cancel Edit' : 'Edit'}</span>
                        </button>

                        <button
                          type="button"
                          className="btn-danger"
                          aria-label={`Remove ${pl.name}`}
                          onClick={() => onRemovePlaylist(pl.id)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="import-form">
                        <div className="form-field">
                          <label htmlFor={editNameId} className="form-label">
                            Playlist Name
                          </label>
                          <input
                            id={editNameId}
                            type="text"
                            className="form-input"
                            value={editName}
                            onChange={(event) => setEditName(event.target.value)}
                          />
                        </div>
                        <div className="form-field">
                          <label htmlFor={editContentId} className="form-label">
                            M3U Content
                          </label>
                          <textarea
                            id={editContentId}
                            className="form-textarea"
                            value={editContent}
                            onChange={(event) => setEditContent(event.target.value)}
                            spellCheck={false}
                          />
                        </div>
                        <div className="playlist-row-actions">
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => handleSaveEdit(pl.id)}
                          >
                            Save Changes
                          </button>
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => {
                              setEditingId(null);
                              setEditError(null);
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
