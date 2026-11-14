import { ref } from 'vue';
import type { TransferSelection } from '@/shared/types';

/** Items to pre-select, or `null` for "everything". */
const preset = ref<Partial<TransferSelection> | null>(null);
const open = ref(false);

/**
 * Opens the Export dialog from anywhere: the header (everything selected) or a context menu
 * (only that collection, connection or SSH server selected).
 */
export function useExportDialog() {
  return {
    open,
    preset,
    show(selection?: Partial<TransferSelection>): void {
      preset.value = selection ?? null;
      open.value = true;
    },
    close(): void {
      open.value = false;
    },
  };
}
