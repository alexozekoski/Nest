/**
 * Type declarations for the parts of the `ssh2` package Nest uses
 * (https://github.com/mscdex/ssh2, v1). Kept local so no extra @types package is needed.
 */
declare module 'ssh2' {
  import { EventEmitter } from 'node:events';
  import type { Duplex, Readable } from 'node:stream';

  /** Pseudo-terminal settings for `Client.shell`. */
  export interface PseudoTtyOptions {
    rows?: number;
    cols?: number;
    height?: number;
    width?: number;
    term?: string;
  }

  export interface ClientChannel extends Duplex {
    stderr: Readable;
    setWindow(rows: number, cols: number, height: number, width: number): void;
    close(): void;
  }

  export interface Prompt {
    prompt: string;
    echo?: boolean;
  }

  export interface ConnectConfig {
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    privateKey?: Buffer | string;
    passphrase?: Buffer | string;
    tryKeyboard?: boolean;
    readyTimeout?: number;
    keepaliveInterval?: number;
    keepaliveCountMax?: number;
    /** Without `hostHash`, receives the raw host key (SSH wire format). Return `false` to abort. */
    hostVerifier?: (key: Buffer) => boolean;
  }

  export interface ClientError extends Error {
    level?: string;
    code?: string;
  }

  export class Client extends EventEmitter {
    connect(config: ConnectConfig): this;
    shell(window: PseudoTtyOptions, callback: (error: Error | undefined, channel: ClientChannel) => void): this;
    end(): this;
    /** Enables / disables Nagle's algorithm on the underlying socket. */
    setNoDelay(noDelay?: boolean): this;
    on(event: 'ready' | 'end' | 'close', listener: () => void): this;
    on(event: 'error', listener: (error: ClientError) => void): this;
    on(event: 'banner', listener: (message: string) => void): this;
    on(
      event: 'keyboard-interactive',
      listener: (name: string, instructions: string, lang: string, prompts: Prompt[], finish: (answers: string[]) => void) => void,
    ): this;
    once(event: 'ready' | 'end' | 'close', listener: () => void): this;
    once(event: 'error', listener: (error: ClientError) => void): this;
  }

  export interface ParsedKey {
    type: string;
    comment: string;
  }

  export const utils: {
    parseKey(data: Buffer | string, passphrase?: Buffer | string): ParsedKey | ParsedKey[] | Error;
  };
}
