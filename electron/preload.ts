/**
 * Preload script: the only bridge between the sandboxed renderer and the main process.
 *
 * It runs with `sandbox: true`, so it may only import `electron`. Shared types are
 * imported with `import type`, which is erased at compile time.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { NestBridge } from '../src/shared/ipc';
import type { AppEvent } from '../src/shared/types';

/** Channel prefixes the renderer is allowed to call (see src/shared/ipc.ts). */
const ALLOWED_PREFIXES = ['app:', 'bridge:', 'connections:', 'db:', 'dialog:', 'http:', 'requests:', 'import:', 'ssh:', 'terminal:', 'transfer:'];

/** Same value as APP_EVENT_CHANNEL in src/shared/ipc.ts (the sandboxed preload cannot import it). */
const APP_EVENT_CHANNEL = 'nest:event';

const bridge: NestBridge = {
  platform: process.platform,
  invoke: (channel, ...args) => {
    if (!ALLOWED_PREFIXES.some((prefix) => channel.startsWith(prefix))) {
      return Promise.reject(new Error(`Blocked IPC channel: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: AppEvent) => listener(payload);
    ipcRenderer.on(APP_EVENT_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(APP_EVENT_CHANNEL, handler);
    };
  },
};

contextBridge.exposeInMainWorld('nest', bridge);
