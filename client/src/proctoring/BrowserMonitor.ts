import type { EventHandle } from './ConditionTracker';
import type { EventType } from './eventTypes';

export interface BrowserMonitorApi {
  open(type: EventType, message?: string, meta?: Record<string, unknown>): EventHandle;
  instant(type: EventType, message?: string, meta?: Record<string, unknown>): void;
}

type ScreenWithExtended = Screen & { isExtended?: boolean } & EventTarget;

// Instant events of the same type closer together than this are merged.
const INSTANT_COOLDOWN_MS = 3000;

/** Tab, focus, fullscreen, clipboard, shortcut and display monitoring. */
export class BrowserMonitor {
  private open = new Map<string, EventHandle>();
  private lastInstant = new Map<EventType, number>();
  private cleanups: (() => void)[] = [];

  constructor(private api: BrowserMonitorApi) {}

  get fullscreen() { return !!document.fullscreenElement; }
  get tabVisible() { return !document.hidden; }

  private start(key: EventType, message?: string, meta?: Record<string, unknown>) {
    if (!this.open.has(key)) this.open.set(key, this.api.open(key, message, meta));
  }

  private stop(key: EventType) {
    this.open.get(key)?.end(Date.now());
    this.open.delete(key);
  }

  private instant(type: EventType, message?: string, meta?: Record<string, unknown>) {
    const now = Date.now();
    if (now - (this.lastInstant.get(type) ?? 0) < INSTANT_COOLDOWN_MS) return;
    this.lastInstant.set(type, now);
    this.api.instant(type, message, meta);
  }

  private on<K extends keyof DocumentEventMap>(target: Document, type: K, fn: (e: DocumentEventMap[K]) => void): void;
  private on<K extends keyof WindowEventMap>(target: Window, type: K, fn: (e: WindowEventMap[K]) => void): void;
  private on(target: EventTarget, type: string, fn: (e: Event) => void) {
    target.addEventListener(type, fn, true);
    this.cleanups.push(() => target.removeEventListener(type, fn, true));
  }

  attach() {
    let blurTimer = 0;

    this.on(document, 'visibilitychange', () => {
      if (document.hidden) {
        this.stop('window_blur'); // counted as a tab switch instead
        this.start('tab_switch', 'Exam tab hidden — switched tab or minimised the window');
      } else {
        this.stop('tab_switch');
      }
    });

    this.on(window, 'blur', () => {
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        if (!document.hidden && !document.hasFocus()) this.start('window_blur', 'Focus moved to another window or application');
      }, 300);
    });
    this.on(window, 'focus', () => {
      window.clearTimeout(blurTimer);
      this.stop('window_blur');
    });

    this.on(document, 'fullscreenchange', () => {
      if (document.fullscreenElement) this.stop('fullscreen_exit');
      else this.start('fullscreen_exit');
    });

    const clipboard = (e: ClipboardEvent) => {
      e.preventDefault();
      this.instant('copy_paste', `${e.type[0].toUpperCase()}${e.type.slice(1)} attempt blocked`);
    };
    this.on(document, 'copy', clipboard);
    this.on(document, 'cut', clipboard);
    this.on(document, 'paste', clipboard);

    this.on(document, 'contextmenu', (e) => {
      e.preventDefault();
      this.instant('right_click');
    });

    this.on(window, 'keydown', (e) => {
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const blocked =
        e.key === 'F12' ||
        (ctrl && e.shiftKey && ['i', 'j', 'c', 'k'].includes(k)) ||
        (ctrl && ['u', 'p', 's'].includes(k));
      if (blocked) {
        e.preventDefault();
        this.instant('devtools_shortcut', `Blocked shortcut: ${[ctrl && 'Ctrl', e.shiftKey && 'Shift', e.key].filter(Boolean).join('+')}`);
      }
    });
    this.on(window, 'keyup', (e) => {
      if (e.key === 'PrintScreen') this.instant('devtools_shortcut', 'Screenshot key (PrintScreen) pressed');
    });

    const checkDisplay = () => {
      const scr = window.screen as ScreenWithExtended;
      if (scr.isExtended) this.start('multiple_monitors', 'More than one display is connected');
      else this.stop('multiple_monitors');

      const split =
        !document.fullscreenElement &&
        (window.outerWidth < screen.availWidth * 0.8 || window.outerHeight < screen.availHeight * 0.7);
      if (split) this.start('window_resized', `Exam window is ${window.outerWidth}×${window.outerHeight} on a ${screen.availWidth}×${screen.availHeight} screen`);
      else this.stop('window_resized');
    };
    this.on(window, 'resize', checkDisplay);
    const scr = window.screen as ScreenWithExtended;
    if ('addEventListener' in scr) {
      scr.addEventListener('change', checkDisplay);
      this.cleanups.push(() => scr.removeEventListener('change', checkDisplay));
    }
    const interval = window.setInterval(checkDisplay, 5000);
    this.cleanups.push(() => window.clearInterval(interval), () => window.clearTimeout(blurTimer));
    checkDisplay();

    // Give the fullscreen request made on "Start" a moment to settle.
    const fsTimer = window.setTimeout(() => {
      if (!document.fullscreenElement) this.start('fullscreen_exit', 'Exam is not running in fullscreen');
    }, 2500);
    this.cleanups.push(() => window.clearTimeout(fsTimer));
    if (document.hidden) this.start('tab_switch');
  }

  detach() {
    this.cleanups.forEach((fn) => fn());
    this.cleanups = [];
    for (const key of [...this.open.keys()]) this.stop(key as EventType);
  }
}
