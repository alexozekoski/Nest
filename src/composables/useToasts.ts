import { ref } from 'vue';
import { createId } from '@/utils/id';

export type ToastKind = 'info' | 'success' | 'error';

export interface Toast {
  id: string;
  kind: ToastKind;
  message: string;
}

const toasts = ref<Toast[]>([]);

function dismiss(id: string): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

function push(kind: ToastKind, message: string): void {
  const id = createId();
  toasts.value = [...toasts.value.slice(-4), { id, kind, message }];
  window.setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 3500);
}

/** Small non-blocking notifications shown in the bottom-right corner. */
export function useToasts() {
  return {
    toasts,
    dismiss,
    info: (message: string) => push('info', message),
    success: (message: string) => push('success', message),
    error: (error: unknown) => push('error', error instanceof Error ? error.message : String(error)),
  };
}
