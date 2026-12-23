import {
  consumeExitUpdateWake as bridgeConsumeExitUpdateWake,
  getDesktopBridge,
  hideWindow as bridgeHideWindow,
  prepareExitUpdateInstall as bridgePrepareExitUpdateInstall,
  setExitUpdatePhase as bridgeSetExitUpdatePhase,
  type DesktopExitUpdatePhase,
} from './desktopBridge';

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'error';

export interface AppUpdateState {
  isTauri: boolean;
  status: AppUpdateStatus;
  pendingVersion: string | null;
  currentVersion: string | null;
  errorMessage: string | null;
  isRechecking?: boolean;
  recheckMessage?: string | null;
}

export interface ExitUpdateResult {
  abortedForReopen: boolean;
}

interface TauriUpdateHandle {
  version: string;
  currentVersion?: string;
  date?: string;
  body?: string;
  download: (onEvent?: (event: unknown) => void) => Promise<void>;
  install: (options?: { restartAfterInstall?: boolean }) => Promise<void>;
  downloadAndInstall?: (onEvent?: (event: unknown) => void) => Promise<void>;
  close?: () => Promise<void>;
}

interface TauriInternalsLike {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback?: (callback: (payload: unknown) => void, once?: boolean) => number;
  metadata?: {
    windows?: Array<{ label: string }>;
  };
}

interface TauriGlobalLike {
  app?: {
    getVersion?: () => Promise<string>;
  };
  updater?: {
    check?: (options?: Record<string, unknown>) => Promise<TauriUpdateHandle | null>;
  };
  process?: {
    relaunch?: () => Promise<void>;
  };
  window?: {
    getCurrentWindow?: () => { hide?: () => Promise<void> };
  };
  webviewWindow?: {
    getAllWebviewWindows?: () => Promise<unknown[]>;
  };
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternalsLike;
    __TAURI__?: TauriGlobalLike;
    __hezpdfInstallStagedUpdateOnExit?: () => Promise<ExitUpdateResult>;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isWindowsPlatform(): boolean {
  const desktop = getDesktopBridge();
  if (desktop?.platform) {
    return desktop.platform === 'windows';
  }
  if (typeof navigator !== 'undefined') {
    const ua = `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase();
    return ua.includes('win');
  }
  return false;
}

/**
 * Runtime-safe dynamic import helper. Passing a `string` parameter together with
 * `@vite-ignore` ensures TypeScript and Vite/AI Studio web builds never fail when
 * `@tauri-apps/*` packages are not installed in the web environment.
 */
async function runtimeDynamicImport<T = Record<string, unknown>>(
  specifier: string
): Promise<T | null> {
  try {
    const mod = await import(/* @vite-ignore */ specifier);
    return (mod as T) ?? null;
  } catch {
    return null;
  }
}

async function resolveTauriAppVersion(): Promise<string | null> {
  if (!isTauriRuntime()) return null;

  const pkgName = '@tauri-apps/api/app';
  const appMod = await runtimeDynamicImport<{ getVersion?: () => Promise<string> }>(pkgName);
  if (typeof appMod?.getVersion === 'function') {
    try {
      const version = await appMod.getVersion();
      if (typeof version === 'string' && version.trim()) return version.trim();
    } catch {
      // fall through to global / IPC fallback
    }
  }

  if (typeof window.__TAURI__?.app?.getVersion === 'function') {
    try {
      const version = await window.__TAURI__.app.getVersion();
      if (typeof version === 'string' && version.trim()) return version.trim();
    } catch {
      // fall through to IPC fallback
    }
  }

  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke === 'function') {
    try {
      const version = await invoke<string>('plugin:app|version');
      if (typeof version === 'string' && version.trim()) return version.trim();
    } catch {
      // ignore
    }
  }

  return null;
}

interface RawUpdaterCheckResponse {
  rid: number;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
}

async function checkForTauriUpdate(): Promise<TauriUpdateHandle | null> {
  if (!isTauriRuntime()) return null;

  const updaterPkg = '@tauri-apps/plugin-updater';
  const updaterMod = await runtimeDynamicImport<{
    check?: (options?: Record<string, unknown>) => Promise<TauriUpdateHandle | null>;
  }>(updaterPkg);

  if (typeof updaterMod?.check === 'function') {
    const result = await updaterMod.check();
    return result ?? null;
  }

  if (typeof window.__TAURI__?.updater?.check === 'function') {
    const result = await window.__TAURI__.updater.check();
    return result ?? null;
  }

  // Fallback directly over Tauri v2 IPC when packages are not bundled as ESM imports
  const internals = window.__TAURI_INTERNALS__;
  if (typeof internals?.invoke === 'function') {
    const invoke = internals.invoke;
    const metadata = await invoke<RawUpdaterCheckResponse | null>('plugin:updater|check', {});
    if (!metadata || typeof metadata.rid !== 'number' || !metadata.version) {
      return null;
    }

    let downloadedBytesRid: number | null = null;
    const handle: TauriUpdateHandle = {
      version: metadata.version,
      currentVersion: metadata.currentVersion,
      date: metadata.date,
      body: metadata.body,
      async download(onEvent?: (event: unknown) => void): Promise<void> {
        const cbId =
          typeof internals.transformCallback === 'function'
            ? internals.transformCallback((evt) => {
                onEvent?.(evt);
              })
            : null;
        const payload: Record<string, unknown> = {
          rid: metadata.rid,
          ...(typeof cbId === 'number' ? { onEvent: `__CHANNEL__:${cbId}` } : {}),
        };
        const bytesRid = await invoke<number>('plugin:updater|download', payload);
        downloadedBytesRid = typeof bytesRid === 'number' ? bytesRid : null;
      },
      async install(options?: { restartAfterInstall?: boolean }): Promise<void> {
        if (downloadedBytesRid == null) {
          throw new Error('Staged update has not been downloaded yet.');
        }
        const bytesRid = downloadedBytesRid;
        await invoke('plugin:updater|install', {
          rid: metadata.rid,
          bytesRid,
          ...(options ? { options } : {}),
        });
        downloadedBytesRid = null;
      },
    };
    return handle;
  }

  throw new Error('Tauri updater plugin is unavailable.');
}

async function relaunchTauriApp(): Promise<void> {
  if (!isTauriRuntime()) return;

  const processPkg = '@tauri-apps/plugin-process';
  const processMod = await runtimeDynamicImport<{ relaunch?: () => Promise<void> }>(processPkg);
  if (typeof processMod?.relaunch === 'function') {
    await processMod.relaunch();
    return;
  }

  if (typeof window.__TAURI__?.process?.relaunch === 'function') {
    await window.__TAURI__.process.relaunch();
    return;
  }

  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke === 'function') {
    await invoke('plugin:process|restart');
  }
}

export async function isLastTauriWindow(fallbackIsLastWindow?: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return false;

  const webviewWinPkg = '@tauri-apps/api/webviewWindow';
  const webviewWinMod = await runtimeDynamicImport<{
    getAllWebviewWindows?: () => Promise<unknown[]>;
  }>(webviewWinPkg);
  if (typeof webviewWinMod?.getAllWebviewWindows === 'function') {
    try {
      const windows = await webviewWinMod.getAllWebviewWindows();
      if (Array.isArray(windows)) {
        return windows.length <= 1;
      }
    } catch {
      // fall through to global / IPC fallback
    }
  }

  if (typeof window.__TAURI__?.webviewWindow?.getAllWebviewWindows === 'function') {
    try {
      const windows = await window.__TAURI__.webviewWindow.getAllWebviewWindows();
      if (Array.isArray(windows)) {
        return windows.length <= 1;
      }
    } catch {
      // fall through to IPC fallback
    }
  }

  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (typeof invoke === 'function') {
    for (const cmd of ['plugin:webview|get_all_webviews', 'plugin:window|get_all_windows']) {
      try {
        const windows = await invoke<unknown[]>(cmd);
        if (Array.isArray(windows)) {
          return windows.length <= 1;
        }
      } catch {
        // try next command
      }
    }
  }

  return Boolean(fallbackIsLastWindow);
}

export async function hideCurrentTauriWindow(): Promise<void> {
  if (!isTauriRuntime()) return;

  try {
    const desktop = getDesktopBridge();
    const hidden =
      typeof desktop?.hideWindow === 'function'
        ? await desktop.hideWindow()
        : await bridgeHideWindow();
    if (hidden) return;
  } catch {
    // fall through to Tauri plugin / IPC fallbacks
  }

  try {
    const winPkg = '@tauri-apps/api/window';
    const winMod = await runtimeDynamicImport<{
      getCurrentWindow?: () => { hide?: () => Promise<void> };
    }>(winPkg);
    const currentWin = winMod?.getCurrentWindow?.();
    if (typeof currentWin?.hide === 'function') {
      await currentWin.hide();
      return;
    }
  } catch {
    // fall through to global / IPC fallback
  }

  try {
    const currentWin = window.__TAURI__?.window?.getCurrentWindow?.();
    if (typeof currentWin?.hide === 'function') {
      await currentWin.hide();
      return;
    }
  } catch {
    // fall through to IPC fallback
  }

  try {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke === 'function') {
      await invoke('plugin:window|hide');
    }
  } catch {
    // never throw or block exit if unavailable
  }
}

// Module-level staged update state
let updateState: AppUpdateState = {
  isTauri: isTauriRuntime(),
  status: 'idle',
  pendingVersion: null,
  currentVersion: null,
  errorMessage: null,
  isRechecking: false,
  recheckMessage: null,
};

let stagedUpdate: TauriUpdateHandle | null = null;
let inFlightCheckPromise: Promise<boolean> | null = null;
let versionLoadPromise: Promise<string | null> | null = null;
let isInstalling = false;

type UpdateListener = (state: AppUpdateState) => void;
const listeners = new Set<UpdateListener>();

function emitState(patch: Partial<AppUpdateState>): void {
  updateState = {
    ...updateState,
    ...patch,
    isTauri: isTauriRuntime(),
  };
  const snapshot = { ...updateState };
  listeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // keep subscriber errors isolated
    }
  });
}

export function getAppUpdateState(): AppUpdateState {
  return {
    ...updateState,
    isTauri: isTauriRuntime(),
  };
}

export function subscribeAppUpdateState(listener: UpdateListener): () => void {
  listeners.add(listener);
  if (isTauriRuntime() && !updateState.currentVersion) {
    void refreshCurrentAppVersion();
  }
  return () => {
    listeners.delete(listener);
  };
}

export function resetTransientAppUpdateStatus(): void {
  if (updateState.status === 'up-to-date' || updateState.status === 'error') {
    emitState({
      status: 'idle',
      errorMessage: null,
      recheckMessage: null,
    });
  } else if (updateState.recheckMessage) {
    emitState({
      recheckMessage: null,
    });
  }
}

export async function refreshCurrentAppVersion(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  if (updateState.currentVersion) return updateState.currentVersion;
  if (versionLoadPromise) return versionLoadPromise;

  versionLoadPromise = resolveTauriAppVersion()
    .then((version) => {
      if (version) {
        emitState({ currentVersion: version });
      }
      return version;
    })
    .catch(() => null)
    .finally(() => {
      versionLoadPromise = null;
    });

  return versionLoadPromise;
}

export async function checkAndStageUpdateSilently(options?: {
  manual?: boolean;
  force?: boolean;
}): Promise<boolean> {
  if (!isTauriRuntime()) return false;

  const isForce = Boolean(options?.force);

  // Already downloaded and waiting for restart/exit
  if (stagedUpdate && updateState.status === 'ready' && !isForce) {
    return true;
  }

  if (inFlightCheckPromise) {
    return inFlightCheckPromise;
  }

  const isManual = Boolean(options?.manual);
  const isRecheckWithStaged = Boolean(isForce && stagedUpdate && updateState.status === 'ready');

  inFlightCheckPromise = (async () => {
    void refreshCurrentAppVersion();

    if (isRecheckWithStaged && stagedUpdate) {
      const currentStaged = stagedUpdate;
      emitState({
        status: 'ready',
        pendingVersion: currentStaged.version,
        isRechecking: true,
        recheckMessage: null,
        errorMessage: null,
      });

      try {
        const update = await checkForTauriUpdate();

        if (update && update.version && update.version !== currentStaged.version) {
          if (update.currentVersion && !updateState.currentVersion) {
            emitState({ currentVersion: update.currentVersion });
          }

          await update.download();

          if (typeof currentStaged.close === 'function') {
            try {
              await currentStaged.close();
            } catch {
              // ignore cleanup errors on superseded staged update
            }
          }

          stagedUpdate = update;
          emitState({
            status: 'ready',
            pendingVersion: update.version,
            isRechecking: false,
            recheckMessage: `Updated staged build to v${update.version}`,
            errorMessage: null,
          });
          return true;
        }

        emitState({
          status: 'ready',
          pendingVersion: currentStaged.version,
          isRechecking: false,
          recheckMessage: `v${currentStaged.version} is already the latest available`,
          errorMessage: null,
        });
        return true;
      } catch {
        emitState({
          status: 'ready',
          pendingVersion: currentStaged.version,
          isRechecking: false,
          recheckMessage: 'Unable to check right now — staged update is still ready',
          errorMessage: null,
        });
        return false;
      } finally {
        inFlightCheckPromise = null;
      }
    }

    emitState({
      status: 'checking',
      errorMessage: null,
      isRechecking: false,
      recheckMessage: null,
    });

    try {
      const update = await checkForTauriUpdate();

      if (!update) {
        emitState({
          status: 'up-to-date',
          pendingVersion: null,
          errorMessage: null,
          isRechecking: false,
          recheckMessage: null,
        });
        return false;
      }

      if (update.currentVersion && !updateState.currentVersion) {
        emitState({ currentVersion: update.currentVersion });
      }

      emitState({
        status: 'downloading',
        pendingVersion: update.version,
        errorMessage: null,
        isRechecking: false,
        recheckMessage: null,
      });

      // Download quietly in the background without triggering an immediate install/restart
      await update.download();

      stagedUpdate = update;
      emitState({
        status: 'ready',
        pendingVersion: update.version,
        errorMessage: null,
        isRechecking: false,
        recheckMessage: null,
      });
      return true;
    } catch (err) {
      if (isManual) {
        emitState({
          status: 'error',
          errorMessage:
            err instanceof Error && err.message
              ? err.message
              : 'Unable to check for updates right now.',
          isRechecking: false,
          recheckMessage: null,
        });
      } else {
        // Silent background check: swallow network/offline errors with zero UI disruption
        emitState({
          status: stagedUpdate ? 'ready' : 'idle',
          errorMessage: null,
          isRechecking: false,
          recheckMessage: null,
        });
      }
      return false;
    } finally {
      inFlightCheckPromise = null;
    }
  })();

  return inFlightCheckPromise;
}

export async function installStagedUpdateNow(): Promise<boolean> {
  if (!isTauriRuntime() || !stagedUpdate || isInstalling) {
    return false;
  }

  isInstalling = true;
  const update = stagedUpdate;

  try {
    await update.install({ restartAfterInstall: true });
    stagedUpdate = null;

    // On Windows NSIS, install() exits and runs the installer automatically.
    // On macOS/Linux, call relaunch() so the app restarts into the new version immediately.
    if (!isWindowsPlatform()) {
      try {
        await relaunchTauriApp();
      } catch {
        // ignore relaunch errors after install succeeded
      }
    }
    return true;
  } catch (err) {
    isInstalling = false;
    emitState({
      status: 'error',
      errorMessage:
        err instanceof Error && err.message ? err.message : 'Failed to install update.',
    });
    return false;
  }
}

async function setExitUpdatePhaseSafe(
  phase: DesktopExitUpdatePhase,
  version?: string
): Promise<void> {
  const desktop = getDesktopBridge();
  try {
    if (typeof desktop?.setExitUpdatePhase === 'function') {
      await desktop.setExitUpdatePhase(phase, version);
      return;
    }
    await bridgeSetExitUpdatePhase(phase, version);
  } catch {
    // ignore on web or older desktop builds
  }
}

async function consumeExitUpdateWakeSafe(): Promise<{
  reopenRequested: boolean;
  paths: string[];
}> {
  const desktop = getDesktopBridge();
  try {
    if (typeof desktop?.consumeExitUpdateWake === 'function') {
      return await desktop.consumeExitUpdateWake();
    }
    return await bridgeConsumeExitUpdateWake();
  } catch {
    return { reopenRequested: false, paths: [] };
  }
}

async function prepareExitUpdateInstallSafe(): Promise<{ shouldRestart: boolean }> {
  const desktop = getDesktopBridge();
  try {
    if (typeof desktop?.prepareExitUpdateInstall === 'function') {
      return await desktop.prepareExitUpdateInstall();
    }
    return await bridgePrepareExitUpdateInstall();
  } catch {
    return { shouldRestart: false };
  }
}

async function invokeExitUpdateInstall(
  update: TauriUpdateHandle,
  shouldRestart: boolean
): Promise<void> {
  try {
    await update.install({ restartAfterInstall: shouldRestart });
  } catch {
    await update.install();
  }
}

export async function installStagedUpdateOnExit(): Promise<ExitUpdateResult> {
  if (!isTauriRuntime() || !stagedUpdate || isInstalling) {
    return { abortedForReopen: false };
  }

  isInstalling = true;
  const update = stagedUpdate;
  stagedUpdate = null;

  try {
    await setExitUpdatePhaseSafe('downloading', update.version);
    const { shouldRestart } = await prepareExitUpdateInstallSafe();
    await invokeExitUpdateInstall(update, shouldRestart);
    if (shouldRestart && !isWindowsPlatform()) {
      try {
        await relaunchTauriApp();
      } catch {
        // ignore relaunch errors after install succeeded
      }
    }
    return { abortedForReopen: false };
  } catch {
    // Always clean up splash and recover the window if the user requested reopen
    isInstalling = false;
    const wake = await consumeExitUpdateWakeSafe();
    return { abortedForReopen: wake.reopenRequested };
  }
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
    timerId = setTimeout(() => {
      timerId = null;
      resolve({ timedOut: true });
    }, Math.max(0, timeoutMs));
  });

  try {
    const guarded = promise.then((value) => ({ timedOut: false as const, value }));
    guarded.catch(() => {});
    return await Promise.race([guarded, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

export async function checkAndInstallUpdateOnExit(options?: {
  checkTimeoutMs?: number;
  installTimeoutMs?: number;
}): Promise<ExitUpdateResult> {
  if (!isTauriRuntime() || isInstalling) {
    return { abortedForReopen: false };
  }

  if (stagedUpdate) {
    return installStagedUpdateOnExit();
  }

  const checkTimeoutMs = options?.checkTimeoutMs ?? 6_000;
  const installTimeoutMs = options?.installTimeoutMs ?? 60_000;

  // Checking phase (zero cooldown — checks on every last-window close)
  await setExitUpdatePhaseSafe('checking');

  let update: TauriUpdateHandle | null = null;
  try {
    const checkResult = await raceWithTimeout(checkForTauriUpdate(), checkTimeoutMs);
    if (checkResult.timedOut || !checkResult.value) {
      const wake = await consumeExitUpdateWakeSafe();
      return { abortedForReopen: wake.reopenRequested };
    }
    update = checkResult.value;
  } catch {
    const wake = await consumeExitUpdateWakeSafe();
    return { abortedForReopen: wake.reopenRequested };
  }

  if (isInstalling) {
    const wake = await consumeExitUpdateWakeSafe();
    return { abortedForReopen: wake.reopenRequested };
  }
  isInstalling = true;

  await setExitUpdatePhaseSafe('downloading', update.version);

  try {
    if (typeof update.download === 'function' && typeof update.install === 'function') {
      const downloadResult = await raceWithTimeout(
        (async () => {
          await update.download();
          return true;
        })(),
        installTimeoutMs
      );

      if (downloadResult.timedOut || !downloadResult.value) {
        isInstalling = false;
        const wake = await consumeExitUpdateWakeSafe();
        return { abortedForReopen: wake.reopenRequested };
      }

      const { shouldRestart } = await prepareExitUpdateInstallSafe();
      await invokeExitUpdateInstall(update, shouldRestart);
      if (shouldRestart && !isWindowsPlatform()) {
        try {
          await relaunchTauriApp();
        } catch {
          // ignore relaunch errors after install succeeded
        }
      }
      return { abortedForReopen: false };
    }

    if (typeof update.downloadAndInstall === 'function') {
      const { shouldRestart } = await prepareExitUpdateInstallSafe();
      const installResult = await raceWithTimeout(
        (async () => {
          await update.downloadAndInstall!();
          return true;
        })(),
        installTimeoutMs
      );
      if (installResult.timedOut || !installResult.value) {
        isInstalling = false;
        const wake = await consumeExitUpdateWakeSafe();
        return { abortedForReopen: wake.reopenRequested };
      }
      if (shouldRestart && !isWindowsPlatform()) {
        try {
          await relaunchTauriApp();
        } catch {
          // ignore relaunch errors after install succeeded
        }
      }
      return { abortedForReopen: false };
    }

    isInstalling = false;
    const wake = await consumeExitUpdateWakeSafe();
    return { abortedForReopen: wake.reopenRequested };
  } catch {
    // Always clean up splash and recover the window if the user requested reopen
    isInstalling = false;
    const wake = await consumeExitUpdateWakeSafe();
    return { abortedForReopen: wake.reopenRequested };
  }
}

// Expose silent exit hook so Tauri native close/exit paths can invoke it cleanly
if (typeof window !== 'undefined') {
  window.__hezpdfInstallStagedUpdateOnExit = installStagedUpdateOnExit;
}
