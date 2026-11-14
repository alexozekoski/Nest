import { ref, watch } from 'vue';
import type { Ref } from 'vue';

/**
 * A ref whose value is saved to `localStorage` (UI preferences such as the active mode
 * or panel sizes). Storage failures are ignored: the value then lives in memory only.
 */
export function usePersistentRef<T>(key: string, initial: T): Ref<T> {
  const storageKey = `nest:${key}`;
  let start = initial;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null) start = JSON.parse(saved) as T;
  } catch {
    /* unavailable or corrupt: keep the default */
  }

  const state = ref(start) as Ref<T>;
  watch(
    state,
    (value) => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(value));
      } catch {
        /* ignore */
      }
    },
    { deep: true },
  );
  return state;
}
