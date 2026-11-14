<template>
  <div ref="root" class="data-grid" tabindex="0" @keydown="onKeydown">
    <div class="toolbar">
      <button class="btn btn-ghost btn-sm" title="Refresh (F5)" :disabled="loading" @click="refresh">
        <AppIcon name="refresh" :size="14" />Refresh
      </button>
      <template v-if="!readonly">
        <div class="toolbar-divider" />
        <button class="btn btn-ghost btn-sm" title="Add row" :disabled="!columns.length" @click="addRow">
          <AppIcon name="plus" :size="14" />Add row
        </button>
        <button class="btn btn-ghost btn-sm" title="Delete selected row (Delete)" :disabled="!selected" @click="toggleDeleteSelected">
          <AppIcon name="trash" :size="14" />Delete row
        </button>
        <button class="btn btn-ghost btn-sm" title="Set selected cell to NULL" :disabled="!canEditSelected" @click="setSelectedNull">
          <AppIcon name="null" :size="14" />Set NULL
        </button>
        <div class="toolbar-divider" />
        <button class="btn btn-sm btn-primary" title="Save changes (Ctrl+S)" :disabled="!pendingCount || saving" @click="save">
          <span v-if="saving" class="spinner small" />
          <AppIcon v-else name="save" :size="14" />
          Save<span v-if="pendingCount" class="pending-count">{{ pendingCount }}</span>
        </button>
        <button class="btn btn-ghost btn-sm" title="Discard changes" :disabled="!pendingCount || saving" @click="discard">
          <AppIcon name="undo" :size="14" />Discard
        </button>
      </template>
      <span v-else class="readonly-note faint">Read-only view</span>

      <span class="spacer" />
      <span v-if="!readonly && columns.length && !hasPrimaryKey" class="no-pk" title="Rows are matched by all their values">
        <AppIcon name="alert" :size="13" /> No primary key
      </span>

      <div class="pager">
        <button class="btn btn-ghost btn-icon btn-sm" title="First page" :disabled="offset === 0" @click="goTo(0)">
          <AppIcon name="chevrons-left" :size="14" />
        </button>
        <button class="btn btn-ghost btn-icon btn-sm" title="Previous page" :disabled="offset === 0" @click="goTo(offset - limit)">
          <AppIcon name="chevron-left" :size="14" />
        </button>
        <span class="range">{{ rangeLabel }}</span>
        <button class="btn btn-ghost btn-icon btn-sm" title="Next page" :disabled="offset + limit >= total" @click="goTo(offset + limit)">
          <AppIcon name="chevron-right" :size="14" />
        </button>
        <button class="btn btn-ghost btn-icon btn-sm" title="Last page" :disabled="offset + limit >= total" @click="goTo(lastPageOffset)">
          <AppIcon name="chevrons-right" :size="14" />
        </button>
        <select v-model.number="limit" class="select input-sm page-size" title="Rows per page" @change="changePageSize">
          <option v-for="size in PAGE_SIZES" :key="size" :value="size">{{ size }} / page</option>
        </select>
      </div>
    </div>

    <div v-if="error" class="error-box">{{ error }}</div>

    <div v-else class="grid-wrap" :class="{ busy: loading }">
      <table class="grid">
        <thead>
          <tr>
            <th class="rownum">#</th>
            <th
              v-for="column in columns"
              :key="column.name"
              class="col-header"
              :title="headerTooltip(column)"
              @click="toggleSort(column.name)"
            >
              <AppIcon v-if="column.primaryKey" name="key" :size="12" class="pk-icon" />
              <span>{{ column.name }}</span>
              <span class="col-type">{{ column.type }}</span>
              <AppIcon v-if="orderBy?.column === column.name" :name="orderBy.direction === 'asc' ? 'sort-asc' : 'sort-desc'" :size="12" class="sort-icon" />
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, r) in rows" :key="`row-${offset}-${r}`" :class="{ deleted: deleted.has(r) }">
            <td class="rownum">{{ offset + r + 1 }}</td>
            <td
              v-for="(column, c) in columns"
              :key="column.name"
              :class="cellClasses(r, c, false)"
              :title="cellTooltip(cellValue(r, c))"
              @mousedown="select(r, c, false)"
              @dblclick="startEdit(r, c, false)"
            >
              <input
                v-if="isEditing(r, c, false) && editing"
                :ref="focusEditor"
                v-model="editing.text"
                class="cell-input"
                @keydown.enter.stop.prevent="commitEdit(true)"
                @keydown.esc.stop.prevent="cancelEdit"
                @keydown.tab.stop.prevent="commitAndMove($event)"
                @blur="commitEdit()"
              />
              <template v-else>{{ describeCell(cellValue(r, c)).text }}</template>
            </td>
          </tr>
          <tr v-for="(row, r) in inserted" :key="`new-${r}`" class="inserted">
            <td class="rownum">+</td>
            <td
              v-for="(column, c) in columns"
              :key="column.name"
              :class="cellClasses(r, c, true)"
              @mousedown="select(r, c, true)"
              @dblclick="startEdit(r, c, true)"
            >
              <input
                v-if="isEditing(r, c, true) && editing"
                :ref="focusEditor"
                v-model="editing.text"
                class="cell-input"
                @keydown.enter.stop.prevent="commitEdit(true)"
                @keydown.esc.stop.prevent="cancelEdit"
                @keydown.tab.stop.prevent="commitAndMove($event)"
                @blur="commitEdit()"
              />
              <template v-else-if="row[c] === undefined"><span class="default">DEFAULT</span></template>
              <template v-else>{{ describeCell(row[c]).text }}</template>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!loading && !rows.length && !inserted.length" class="no-rows">No rows</div>
      <div v-if="loading" class="loading-overlay"><span class="spinner" /></div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Paginated, sortable and editable grid for one table.
 *
 * Edits are collected locally (modified cells, new rows, deleted rows) and written in a
 * single transaction when the user clicks Save. Double-click a cell (or press Enter/F2)
 * to edit it; Tab / Shift+Tab confirm and move; Delete marks the selected row for deletion;
 * Ctrl+S saves.
 */
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import { api } from '@/api';
import { useConnections } from '@/composables/useConnections';
import { usePersistentRef } from '@/composables/usePersistentRef';
import { useDialogs } from '@/composables/useDialogs';
import { useToasts } from '@/composables/useToasts';
import type { ColumnInfo, PageRequest, RowChangeSet, RowKey } from '@/shared/types';
import { cellEditText, describeCell, formatNumber } from '@/utils/format';
import AppIcon from '../common/AppIcon.vue';

const PAGE_SIZES = [50, 100, 250, 500, 1000];

const props = defineProps<{
  connectionId: string;
  schema: string;
  table: string;
  readonly?: boolean;
}>();
const emit = defineEmits<{ (e: 'dirty', dirty: boolean): void }>();

const { ensureConnected, loadTables } = useConnections();
const dialogs = useDialogs();
const toasts = useToasts();

/* ---------------------------------- Data ---------------------------------- */

const columns = ref<ColumnInfo[]>([]);
const rows = shallowRef<unknown[][]>([]);
const total = ref(0);
const offset = ref(0);
const limit = usePersistentRef('grid:pageSize', 100);
const orderBy = ref<PageRequest['orderBy']>();
const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);

/* ----------------------------- Pending changes ----------------------------- */

/** Modified cells of existing rows, keyed by `row:column` index. */
const edits = reactive<Record<string, unknown>>({});
/** Indexes of existing rows marked for deletion. */
const deleted = reactive(new Set<number>());
/** New rows; `undefined` means "use the column default". */
const inserted = ref<unknown[][]>([]);

interface CellRef {
  row: number;
  col: number;
  isNew: boolean;
}
const selected = ref<CellRef | null>(null);
const editing = ref<(CellRef & { text: string }) | null>(null);
const root = ref<HTMLElement | null>(null);

/** Gives keyboard focus back to the grid (after editing a cell) so shortcuts keep working. */
function focusGrid(): void {
  void nextTick(() => root.value?.focus({ preventScroll: true }));
}

const hasPrimaryKey = computed(() => columns.value.some((c) => c.primaryKey));
const editedRows = computed(() => new Set(Object.keys(edits).map((key) => Number(key.split(':')[0]))));
const pendingCount = computed(
  () => [...editedRows.value].filter((r) => !deleted.has(r)).length + deleted.size + inserted.value.length,
);
const lastPageOffset = computed(() => Math.max(0, Math.floor((total.value - 1) / limit.value) * limit.value));
const rangeLabel = computed(() => {
  if (!total.value) return '0 rows';
  const from = offset.value + 1;
  const to = Math.min(offset.value + rows.value.length, total.value);
  return `${formatNumber(from)}–${formatNumber(to)} of ${formatNumber(total.value)}`;
});
const canEditSelected = computed(() => {
  const cell = selected.value;
  if (!cell || props.readonly) return false;
  return cell.isNew || !deleted.has(cell.row);
});

watch(pendingCount, (count) => emit('dirty', count > 0));

const tableRef = () => ({ schema: props.schema, table: props.table });
const cellKey = (row: number, col: number) => `${row}:${col}`;

function clearPending(): void {
  for (const key of Object.keys(edits)) delete edits[key];
  deleted.clear();
  inserted.value = [];
  editing.value = null;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    // Reconnects transparently if the session was closed (e.g. after editing the connection).
    await ensureConnected(props.connectionId);
    const page = await api.db.rows(props.connectionId, tableRef(), {
      offset: offset.value,
      limit: limit.value,
      orderBy: orderBy.value,
    });
    columns.value = page.columns;
    rows.value = page.rows;
    total.value = page.totalRows;
    clearPending();
    if (selected.value && (selected.value.row >= page.rows.length || selected.value.isNew)) selected.value = null;

    // After deleting the last rows of the last page, step back one page.
    if (!page.rows.length && offset.value > 0) {
      offset.value = lastPageOffset.value;
      await load();
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

/** Asks before throwing away unsaved edits. Resolves `true` when it is safe to continue. */
async function confirmDiscard(): Promise<boolean> {
  if (!pendingCount.value) return true;
  return dialogs.confirm({
    title: 'Discard changes?',
    message: `You have ${pendingCount.value} unsaved change(s) in ${props.table}.`,
    confirmLabel: 'Discard',
    danger: true,
  });
}

async function refresh(): Promise<void> {
  if (await confirmDiscard()) await load();
}

async function goTo(nextOffset: number): Promise<void> {
  if (!(await confirmDiscard())) return;
  offset.value = Math.max(0, Math.min(nextOffset, lastPageOffset.value));
  await load();
}

async function changePageSize(): Promise<void> {
  offset.value = 0;
  await load();
}

async function toggleSort(column: string): Promise<void> {
  if (!(await confirmDiscard())) return;
  const current = orderBy.value;
  if (!current || current.column !== column) orderBy.value = { column, direction: 'asc' };
  else if (current.direction === 'asc') orderBy.value = { column, direction: 'desc' };
  else orderBy.value = undefined;
  offset.value = 0;
  await load();
}

/* --------------------------------- Display -------------------------------- */

function cellValue(row: number, col: number): unknown {
  const key = cellKey(row, col);
  return key in edits ? edits[key] : rows.value[row]?.[col];
}

function cellClasses(row: number, col: number, isNew: boolean): Record<string, boolean> {
  const value = isNew ? inserted.value[row]?.[col] : cellValue(row, col);
  const kind = value === undefined ? 'default' : describeCell(value).kind;
  return {
    [`cell-${kind}`]: true,
    selected: selected.value?.row === row && selected.value.col === col && selected.value.isNew === isNew,
    edited: !isNew && cellKey(row, col) in edits,
    editing: isEditing(row, col, isNew),
  };
}

function cellTooltip(value: unknown): string | undefined {
  const text = describeCell(value).text;
  return text.length > 40 ? text.slice(0, 2000) : undefined;
}

function headerTooltip(column: ColumnInfo): string {
  const parts = [`${column.name} ${column.type}`, column.nullable ? 'NULL' : 'NOT NULL'];
  if (column.primaryKey) parts.push('PRIMARY KEY');
  if (column.defaultValue !== null) parts.push(`DEFAULT ${column.defaultValue}`);
  if (column.extra) parts.push(column.extra);
  return `${parts.join(' · ')}\nClick to sort`;
}

/* --------------------------------- Editing -------------------------------- */

function select(row: number, col: number, isNew: boolean): void {
  if (editing.value && !isEditing(row, col, isNew)) commitEdit();
  selected.value = { row, col, isNew };
}

function isEditing(row: number, col: number, isNew: boolean): boolean {
  const e = editing.value;
  return Boolean(e && e.row === row && e.col === col && e.isNew === isNew);
}

function startEdit(row: number, col: number, isNew: boolean): void {
  if (props.readonly) return;
  if (!isNew && deleted.has(row)) return;
  const value = isNew ? inserted.value[row]?.[col] : cellValue(row, col);
  if (value instanceof Uint8Array) {
    toasts.info('Binary values cannot be edited in the grid. Use the SQL editor instead.');
    return;
  }
  selected.value = { row, col, isNew };
  editing.value = { row, col, isNew, text: value === undefined ? '' : cellEditText(value) };
}

let focusedEditor: HTMLInputElement | null = null;
/**
 * Function ref: focuses the cell editor once when it appears and selects its text, so
 * typing replaces the value. Waits a tick because v-model fills the input after refs are set.
 */
function focusEditor(el: unknown): void {
  if (el instanceof HTMLInputElement && el !== focusedEditor) {
    focusedEditor = el;
    void nextTick(() => {
      el.focus();
      el.select();
    });
  } else if (!el) {
    focusedEditor = null;
  }
}

/** Confirms the cell being edited. `refocus` returns focus to the grid (keyboard confirm). */
function commitEdit(refocus = false): void {
  const current = editing.value;
  if (!current) return;
  editing.value = null;
  if (refocus) focusGrid();

  if (current.isNew) {
    const row = inserted.value[current.row];
    if (row) row[current.col] = current.text;
    return;
  }

  const original = rows.value[current.row]?.[current.col];
  const key = cellKey(current.row, current.col);
  const unchanged = original !== null && original !== undefined && current.text === cellEditText(original);
  const stillNull = (original === null || original === undefined) && current.text === '' && !(key in edits);
  if (unchanged || stillNull) delete edits[key];
  else edits[key] = current.text;
}

function cancelEdit(): void {
  editing.value = null;
  focusGrid();
}

/** Tab / Shift+Tab: confirm the edit and select the next / previous cell. */
function commitAndMove(event: KeyboardEvent): void {
  commitEdit(true);
  moveSelection(0, event.shiftKey ? -1 : 1);
}

function setSelectedNull(): void {
  const cell = selected.value;
  if (!cell || !canEditSelected.value) return;
  editing.value = null;
  if (cell.isNew) {
    const row = inserted.value[cell.row];
    if (row) row[cell.col] = null;
    return;
  }
  const original = rows.value[cell.row]?.[cell.col];
  const key = cellKey(cell.row, cell.col);
  if (original === null) delete edits[key];
  else edits[key] = null;
}

function addRow(): void {
  inserted.value.push(new Array(columns.value.length).fill(undefined));
  selected.value = { row: inserted.value.length - 1, col: 0, isNew: true };
}

function toggleDeleteSelected(): void {
  const cell = selected.value;
  if (!cell || props.readonly) return;
  if (cell.isNew) {
    inserted.value.splice(cell.row, 1);
    selected.value = null;
  } else if (deleted.has(cell.row)) {
    deleted.delete(cell.row);
  } else {
    deleted.add(cell.row);
  }
}

async function discard(): Promise<void> {
  clearPending();
}

/* ---------------------------------- Save ---------------------------------- */

/** Identifies a row by its primary key, or by every column when there is none. */
function rowKey(row: unknown[]): RowKey {
  const keyColumns = hasPrimaryKey.value ? columns.value.filter((c) => c.primaryKey) : columns.value;
  const key: RowKey = {};
  for (const column of keyColumns) key[column.name] = row[columns.value.indexOf(column)];
  return key;
}

function buildChangeSet(): RowChangeSet {
  const changes: RowChangeSet = { inserts: [], updates: [], deletes: [] };

  for (const index of deleted) changes.deletes.push(rowKey(rows.value[index]));

  for (const index of editedRows.value) {
    if (deleted.has(index)) continue;
    const values: Record<string, unknown> = {};
    columns.value.forEach((column, c) => {
      const key = cellKey(index, c);
      if (key in edits) values[column.name] = edits[key];
    });
    changes.updates.push({ key: rowKey(rows.value[index]), values });
  }

  for (const row of inserted.value) {
    const values: Record<string, unknown> = {};
    columns.value.forEach((column, c) => {
      if (row[c] !== undefined) values[column.name] = row[c];
    });
    changes.inserts.push(values);
  }
  return changes;
}

async function save(): Promise<void> {
  if (!pendingCount.value || saving.value) return;
  commitEdit();
  saving.value = true;
  try {
    await ensureConnected(props.connectionId);
    const summary = await api.db.applyChanges(props.connectionId, tableRef(), buildChangeSet());
    const parts = [
      summary.inserted && `${summary.inserted} inserted`,
      summary.updated && `${summary.updated} updated`,
      summary.deleted && `${summary.deleted} deleted`,
    ].filter(Boolean);
    toasts.success(`Saved: ${parts.join(', ') || 'no changes'}`);
    await load();
    // Keep the row counts / sizes shown in the explorer up to date.
    void loadTables(props.connectionId, props.schema).catch(() => undefined);
  } catch (err) {
    // The transaction was rolled back: keep the edits so the user can fix them.
    toasts.error(err);
  } finally {
    saving.value = false;
  }
}

/* -------------------------------- Keyboard -------------------------------- */

function moveSelection(dRow: number, dCol: number): void {
  const cell = selected.value;
  if (!cell) return;
  const existing = rows.value.length;
  const totalRows = existing + inserted.value.length;
  const absolute = (cell.isNew ? existing + cell.row : cell.row) + dRow;
  const nextAbsolute = Math.min(Math.max(absolute, 0), totalRows - 1);
  const col = Math.min(Math.max(cell.col + dCol, 0), columns.value.length - 1);
  selected.value =
    nextAbsolute >= existing
      ? { row: nextAbsolute - existing, col, isNew: true }
      : { row: nextAbsolute, col, isNew: false };
}

function onKeydown(event: KeyboardEvent): void {
  if (editing.value) return;
  const ctrl = event.ctrlKey || event.metaKey;

  if (ctrl && event.key.toLowerCase() === 's') {
    event.preventDefault();
    event.stopPropagation(); // already handled; the workspace-level shortcut must not run too
    void save();
    return;
  }
  if (event.key === 'F5') {
    event.preventDefault();
    void refresh();
    return;
  }

  const cell = selected.value;
  if (!cell) return;

  if (ctrl && event.key.toLowerCase() === 'c') {
    const value = cell.isNew ? inserted.value[cell.row]?.[cell.col] : cellValue(cell.row, cell.col);
    void navigator.clipboard.writeText(value === undefined || value === null ? '' : describeCell(value).text);
    return;
  }

  switch (event.key) {
    case 'ArrowUp':
      moveSelection(-1, 0);
      break;
    case 'ArrowDown':
      moveSelection(1, 0);
      break;
    case 'ArrowLeft':
      moveSelection(0, -1);
      break;
    case 'ArrowRight':
      moveSelection(0, 1);
      break;
    case 'Enter':
    case 'F2':
      startEdit(cell.row, cell.col, cell.isNew);
      break;
    case 'Delete':
      toggleDeleteSelected();
      break;
    default:
      return;
  }
  event.preventDefault();
}

defineExpose({
  /** Reloads the current page, discarding pending edits. */
  reload: load,
  /** Saves pending edits (used by the workspace-level Ctrl+S). */
  save,
  hasPendingChanges: () => pendingCount.value > 0,
  /** What the grid shows (at most `maxRows` rows), read by the assistant bridge. */
  snapshot: (maxRows: number) => ({
    loading: loading.value,
    error: error.value,
    columns: columns.value.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, primaryKey: c.primaryKey, defaultValue: c.defaultValue })),
    rows: rows.value.slice(0, maxRows),
    rowsShown: Math.min(rows.value.length, maxRows),
    rowsOnPage: rows.value.length,
    totalRows: total.value,
    offset: offset.value,
    pageSize: limit.value,
    orderBy: orderBy.value ?? null,
    unsavedChanges: pendingCount.value,
  }),
});

void load();
</script>

<style scoped>
.data-grid {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  outline: none;
}
.pending-count {
  min-width: 18px;
  height: 16px;
  margin-left: 2px;
  padding: 0 5px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.25);
  font-size: 10.5px;
  line-height: 16px;
}
.readonly-note {
  margin-left: 8px;
  font-size: var(--text-sm);
}
.no-pk {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-right: 10px;
  color: var(--warning);
  font-size: var(--text-sm);
}
.pager {
  display: flex;
  align-items: center;
  gap: 2px;
}
.range {
  min-width: 120px;
  color: var(--text-muted);
  font-size: var(--text-sm);
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.page-size {
  width: 112px;
  margin-left: 6px;
}
.grid-wrap {
  position: relative;
}
.grid-wrap.busy .grid {
  opacity: 0.55;
}
.col-header {
  cursor: pointer;
}
.col-header:hover {
  background: var(--panel-hover);
}
.pk-icon {
  margin-right: 5px;
  color: var(--warning);
}
.sort-icon {
  margin-left: 4px;
  color: var(--accent);
}
.grid td {
  cursor: default;
}
.grid td.selected {
  box-shadow: inset 0 0 0 1.5px var(--accent);
}
.grid td.edited {
  background: rgba(251, 191, 36, 0.12);
}
.grid td.editing {
  padding: 0;
}
.grid tr.deleted td:not(.rownum) {
  background: var(--danger-soft);
  color: var(--text-faint);
  text-decoration: line-through;
}
.grid tr.inserted td {
  background: rgba(52, 211, 153, 0.07);
}
.grid tr.inserted .rownum {
  color: var(--success);
  font-weight: 700;
}
.default {
  color: var(--text-faint);
  font-style: italic;
}
.cell-input {
  width: 100%;
  min-width: 140px;
  height: 27px;
  padding: 0 9px;
  border: none;
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  background: var(--bg-sunken);
  color: var(--text);
  font: inherit;
  user-select: text;
}
.no-rows {
  padding: 28px;
  color: var(--text-faint);
  text-align: center;
}
.loading-overlay {
  position: absolute;
  top: 60px;
  left: 50%;
}
.spinner.small {
  width: 12px;
  height: 12px;
}
</style>
