// Copied verbatim from the vendored UI kit removed in #69: same window listener, same effect deps.
import { useEffect } from 'react';

// Chat GPT scraped keys from: https://developer.mozilla.org/en-US/docs/Web/API/UI_Events/Keyboard_event_key_values
type Key =
  | 'Backspace'
  | 'Tab'
  | 'Enter'
  | 'Shift'
  | 'Control'
  | 'Alt'
  | 'Pause'
  | 'CapsLock'
  | 'Escape'
  | 'Space'
  | 'PageUp'
  | 'PageDown'
  | 'End'
  | 'Home'
  | 'ArrowLeft'
  | 'ArrowUp'
  | 'ArrowRight'
  | 'ArrowDown'
  | 'PrintScreen'
  | 'Insert'
  | 'Delete'
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | 'a'
  | 'b'
  | 'c'
  | 'd'
  | 'e'
  | 'f'
  | 'g'
  | 'h'
  | 'i'
  | 'j'
  | 'k'
  | 'l'
  | 'm'
  | 'n'
  | 'o'
  | 'p'
  | 'q'
  | 'r'
  | 's'
  | 't'
  | 'u'
  | 'v'
  | 'w'
  | 'x'
  | 'y'
  | 'z'
  | 'Meta'
  | 'ContextMenu'
  | 'F1'
  | 'F2'
  | 'F3'
  | 'F4'
  | 'F5'
  | 'F6'
  | 'F7'
  | 'F8'
  | 'F9'
  | 'F10'
  | 'F11'
  | 'F12'
  | 'NumLock'
  | 'ScrollLock'
  | 'AudioVolumeMute'
  | 'AudioVolumeDown'
  | 'AudioVolumeUp'
  | 'MediaTrackNext'
  | 'MediaTrackPrevious'
  | 'MediaStop'
  | 'MediaPlayPause'
  | 'LaunchMail'
  | 'LaunchApp1'
  | 'LaunchApp2'
  | 'Unidentified';

interface KeyDownOptions {
  active: boolean;
  key: Key;
  withAltKey?: boolean;
  withCtrlKey?: boolean;
  withShiftKey?: boolean;
  withMetaKey?: boolean;
  /**
   * Handle the key first (capture phase) and stop every other window listener from seeing it: for a
   * popup above another surface that listens for the same key (#155).
   */
  capture?: boolean;
}

const useKeyDown = ({ active, key, withAltKey, withCtrlKey, withShiftKey, withMetaKey, capture = false }: KeyDownOptions, callback: (e: KeyboardEvent) => void) => {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        active &&
        key === e.key &&
        (!withAltKey || (withAltKey && e.altKey)) &&
        (!withCtrlKey || (withCtrlKey && e.ctrlKey)) &&
        (!withShiftKey || (withShiftKey && e.shiftKey)) &&
        (!withMetaKey || (withMetaKey && e.metaKey))
      ) {
        e.preventDefault();
        if (capture) e.stopImmediatePropagation();
        else e.stopPropagation();

        callback(e);
      }
    };

    window.addEventListener('keydown', handleKeyDown, capture);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, capture);
    };
  }, [key, active, withAltKey, withCtrlKey, withShiftKey, withMetaKey, capture, callback]);

  return null;
};

export { useKeyDown };
