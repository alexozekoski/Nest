import { toRaw } from 'vue';
import type { IpcArgs, IpcChannel, IpcResult } from '@/shared/ipc';

/**
 * Calls a main-process handler through the preload bridge.
 *
 * Arguments are converted to plain objects first: Vue reactive proxies cannot be
 * cloned across the context bridge. Errors returned by the main process are
 * re-thrown as regular `Error`s.
 */
export async function invoke<C extends IpcChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResult<C>> {
  const bridge = window.nest;
  if (!bridge) {
    throw new Error('Nest must run inside Electron. Start it with "npm run dev".');
  }
  const plainArgs = args.map((arg) => toPlain(arg)) as IpcArgs<C>;
  const response = await bridge.invoke(channel, ...plainArgs);
  if (!response.ok) throw new Error(response.error);
  return response.data;
}

/** Deeply unwraps Vue proxies while keeping binary data and dates intact. */
export function toPlain<T>(value: T): T {
  const raw = toRaw(value) as unknown;
  if (raw === null || typeof raw !== 'object') return raw as T;
  if (raw instanceof Uint8Array || raw instanceof Date || raw instanceof ArrayBuffer) return raw as T;
  if (Array.isArray(raw)) return raw.map((item) => toPlain(item)) as T;

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    if (item !== undefined) result[key] = toPlain(item);
  }
  return result as T;
}
