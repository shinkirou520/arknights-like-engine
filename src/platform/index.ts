/**
 * What differs between a browser tab and the Android app. The app's WebView injects `AndroidShell`
 * (see android/app/src/main/java/.../ShellBridge.java); everywhere else the web equivalents are used.
 */
interface AndroidShell {
  /** Opens the system "save as" dialog and writes `text` to the chosen file. */
  saveFile(name: string, mime: string, text: string): void;
  haptic(kind: string): void;
  keepScreenOn(on: boolean): void;
  version(): string;
}

declare global {
  interface Window {
    AndroidShell?: AndroidShell;
    /** Called by the app on the system back gesture; false = nothing to go back from. */
    __akBack?: () => boolean;
  }
}

const shell = typeof window !== 'undefined' ? window.AndroidShell : undefined;
export const isApp = !!shell;
export const appVersion = () => shell?.version() ?? null;

/** Save text as a file: system dialog in the app, a download in the browser. */
export function saveTextFile(name: string, text: string, mime = 'application/json'): void {
  if (shell) {
    shell.saveFile(name, mime, text);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const saveJsonFile = (name: string, data: unknown) => saveTextFile(name, `${JSON.stringify(data, null, 2)}\n`);

/** Short tactile feedback: `tick` = selection, `confirm` = committed action, `reject` = not possible. */
export function haptic(kind: 'tick' | 'confirm' | 'reject'): void {
  if (shell) shell.haptic(kind);
  else if (matchMedia('(pointer: coarse)').matches) navigator.vibrate?.(kind === 'tick' ? 6 : kind === 'confirm' ? 14 : [12, 40, 12]);
}

export function keepScreenOn(on: boolean): void {
  shell?.keepScreenOn(on);
}

type BackHandler = () => boolean;
const backStack: BackHandler[] = [];

/**
 * Register a handler for the system back gesture (latest first; return true when it did something).
 * Returns an unregister function.
 */
export function onBack(fn: BackHandler): () => void {
  backStack.push(fn);
  return () => {
    const i = backStack.lastIndexOf(fn);
    if (i >= 0) backStack.splice(i, 1);
  };
}

if (typeof window !== 'undefined') {
  window.__akBack = () => {
    for (let i = backStack.length - 1; i >= 0; i--) if (backStack[i]()) return true;
    return false;
  };
}
