import type { NestBridge } from './shared/ipc';

declare global {
  interface Window {
    /** Bridge exposed by `electron/preload.ts`. Undefined when the UI runs outside Electron. */
    nest?: NestBridge;
  }
}

export {};
