import { shallowRef } from 'vue';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  /** Renders the confirm button in red. */
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  message?: string;
  label?: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
}

/** The dialog currently on screen, rendered by `DialogHost.vue`. */
export type ActiveDialog =
  | ({ kind: 'confirm'; resolve: (value: boolean) => void } & ConfirmOptions)
  | ({ kind: 'prompt'; resolve: (value: string | null) => void } & PromptOptions);

const active = shallowRef<ActiveDialog | null>(null);

/**
 * Promise-based replacements for `window.confirm` / `window.prompt`, which must not be
 * used in Electron (they block the renderer).
 */
export function useDialogs() {
  function confirm(options: ConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => {
      active.value = { kind: 'confirm', ...options, resolve };
    });
  }

  function prompt(options: PromptOptions): Promise<string | null> {
    return new Promise((resolve) => {
      active.value = { kind: 'prompt', ...options, resolve };
    });
  }

  function close(): void {
    active.value = null;
  }

  return { active, confirm, prompt, close };
}
