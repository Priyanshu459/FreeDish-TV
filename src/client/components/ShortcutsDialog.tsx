import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: ReadonlyArray<{ keys: string[]; description: string }> = [
  { keys: ['/', 'Ctrl+K'], description: 'Focus real-time channel search' },
  { keys: ['Enter'], description: 'Play top search result' },
  { keys: ['[', ']'], description: 'Previous or next channel' },
  { keys: ['Space', 'K'], description: 'Play or pause stream' },
  { keys: ['M'], description: 'Mute or unmute audio' },
  { keys: ['F'], description: 'Toggle fullscreen mode' },
  { keys: ['T'], description: 'Toggle theater mode' },
  { keys: ['P'], description: 'Toggle Picture-in-Picture' },
  { keys: ['C'], description: 'Toggle captions / subtitles' },
  { keys: ['S'], description: 'Save or remove current channel from favorites' },
  { keys: ['←', '→'], description: 'Seek backward or forward 10 seconds (VOD)' },
  { keys: ['↑', '↓'], description: 'Increase or decrease volume by 10%' },
  { keys: ['?'], description: 'Open keyboard shortcuts reference' },
];

function isOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

export function ShortcutsDialog({ open, onClose }: ShortcutsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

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
    onClose();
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
          Player Keyboard Shortcuts
        </h2>
        <button
          type="button"
          className="btn-ghost btn-icon-only"
          aria-label="Close shortcuts dialog"
          autoFocus
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body">
        <dl className="shortcuts-list">
          {SHORTCUTS.map((item) => (
            <div key={item.description} className="shortcut-row">
              <dt>
                {item.keys.map((keyLabel) => (
                  <kbd key={keyLabel} className="kbd-key">
                    {keyLabel}
                  </kbd>
                ))}
              </dt>
              <dd>{item.description}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
