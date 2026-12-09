import { ref } from 'vue';

/** The workspaces Nest can switch between. */
export type AppMode = 'http' | 'database' | 'ssh' | 'terminal';

/** Workspace shown when the app starts. */
export const INITIAL_MODE: AppMode = 'http';

/** Always starts in the HTTP workspace; switching is kept only for the current session. */
const mode = ref<AppMode>(INITIAL_MODE);

/** Shared state for the active workspace. */
export function useAppMode() {
  return {
    mode,
    setMode: (value: AppMode) => {
      mode.value = value;
    },
  };
}
