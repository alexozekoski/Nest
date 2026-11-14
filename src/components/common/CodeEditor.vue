<template>
  <div class="code-editor" :class="{ readonly }">
    <pre ref="gutter" class="gutter" aria-hidden="true">{{ lineNumbers }}</pre>
    <div class="area">
      <pre ref="layer" class="layer" aria-hidden="true"><code v-html="highlighted" /></pre>
      <textarea
        ref="textarea"
        class="input-layer"
        :value="modelValue"
        :placeholder="placeholder"
        :readonly="readonly"
        spellcheck="false"
        autocomplete="off"
        autocapitalize="off"
        wrap="off"
        @input="onInput"
        @scroll="onScroll"
        @keydown="onKeydown"
        @blur="closeCompletion"
        @mousedown="closeCompletion"
      />
    </div>

    <Teleport to="body">
      <ul
        v-if="completion.open"
        ref="popup"
        class="completion"
        role="listbox"
        :style="{ top: `${completion.top}px`, left: `${completion.left}px`, maxHeight: `${completion.maxHeight}px` }"
        @mousedown.prevent
      >
        <li
          v-for="(item, index) in completion.items"
          :key="`${index}:${item.kind}:${item.label}`"
          class="completion-item"
          :class="{ selected: index === completion.selected }"
          role="option"
          :aria-selected="index === completion.selected"
          @mousemove="hoverItem($event, index)"
          @click="acceptCompletion(index)"
        >
          <span class="kind" :class="`kind-${item.kind}`" :title="item.kind">{{ kindLetter(item.kind) }}</span>
          <span class="label">{{ item.label }}</span>
          <span v-if="item.detail" class="detail">{{ item.detail }}</span>
        </li>
      </ul>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
/**
 * Lightweight code editor: a transparent <textarea> on top of a syntax-highlighted <pre>.
 *
 * Shortcuts: Tab indents, Enter keeps the current indentation and Ctrl/Cmd+Enter emits `run`.
 * With a `completer`, suggestions pop up while typing (and with Ctrl+Space): ↑/↓ to choose,
 * Enter or Tab to insert, Esc to close.
 * No external editor library is needed, which keeps the bundle small.
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue';
import { highlight, escapeHtml } from '@/utils/highlight';
import type { CodeLanguage } from '@/utils/highlight';
import type { Completer, CompletionItem } from './types';

/** Above this size the text is shown without colors to keep typing fast. */
const HIGHLIGHT_LIMIT = 200_000;

const props = withDefaults(
  defineProps<{
    modelValue: string;
    language?: CodeLanguage;
    placeholder?: string;
    readonly?: boolean;
    /** Enables autocompletion. */
    completer?: Completer;
  }>(),
  { language: 'text', placeholder: '', readonly: false, completer: undefined },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  (e: 'run'): void;
}>();

const textarea = ref<HTMLTextAreaElement | null>(null);
const layer = ref<HTMLElement | null>(null);
const gutter = ref<HTMLElement | null>(null);

const lineNumbers = computed(() => {
  const count = props.modelValue.split('\n').length;
  return Array.from({ length: count }, (_, i) => i + 1).join('\n');
});

const highlighted = computed(() => {
  const code = props.modelValue;
  const html = code.length > HIGHLIGHT_LIMIT ? escapeHtml(code) : highlight(code, props.language);
  // A trailing newline keeps the last line of the overlay aligned with the textarea.
  return `${html}\n`;
});

function onInput(event: Event): void {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value);
  if (!props.completer || suppressCompletion) return;
  const { inputType, data } = event as InputEvent;
  const typedWordChar = inputType === 'insertText' && Boolean(data) && /[\w$.]$/.test(data ?? '');
  const deleted = completion.open && Boolean(inputType?.startsWith('delete'));
  // Hide the old list right away: until the new one arrives, Enter / Tab keep their normal meaning.
  closeCompletion();
  if (typedWordChar || deleted) void requestCompletion(false);
}

function onScroll(): void {
  syncScroll();
  if (completion.open) positionPopup();
}

function syncScroll(): void {
  const el = textarea.value;
  if (!el) return;
  if (layer.value) {
    layer.value.scrollTop = el.scrollTop;
    layer.value.scrollLeft = el.scrollLeft;
  }
  if (gutter.value) gutter.value.scrollTop = el.scrollTop;
}

/** Inserts text at the caret, keeping the browser undo history when possible. */
function insertText(text: string): void {
  const el = textarea.value;
  if (!el) return;
  // execCommand keeps Ctrl+Z working; setRangeText is the fallback.
  if (!document.execCommand('insertText', false, text)) {
    el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end');
    emit('update:modelValue', el.value);
  }
}

/* ------------------------------------------------------------------ Autocompletion */

const popup = ref<HTMLElement | null>(null);
const completion = reactive({
  open: false,
  items: [] as CompletionItem[],
  selected: 0,
  from: 0,
  to: 0,
  top: 0,
  left: 0,
  maxHeight: 260,
});
let requestId = 0;
let suppressCompletion = false;
const POPUP_WIDTH = 360;
const ITEM_HEIGHT = 26;

const KIND_LETTERS: Record<string, string> = { keyword: 'K', function: 'F', table: 'T', view: 'V', column: 'C', schema: 'S' };
function kindLetter(kind: string): string {
  return KIND_LETTERS[kind] ?? kind.charAt(0).toUpperCase();
}

async function requestCompletion(explicit: boolean): Promise<void> {
  const el = textarea.value;
  if (!el || !props.completer || props.readonly) return;
  if (el.selectionStart !== el.selectionEnd) {
    closeCompletion();
    return;
  }
  const id = ++requestId;
  let result;
  try {
    result = await props.completer(el.value, el.selectionStart, explicit);
  } catch {
    result = null;
  }
  // Ignore answers that arrive after the user typed on or left the editor.
  if (id !== requestId || document.activeElement !== el) return;
  if (!result || !result.items.length) {
    closeCompletion();
    return;
  }
  completion.items = result.items;
  completion.from = result.from;
  completion.to = result.to;
  completion.selected = 0;
  completion.open = true;
  positionPopup();
  await nextTick();
  scrollSelectedIntoView();
}

function closeCompletion(): void {
  requestId++;
  completion.open = false;
}

function acceptCompletion(index = completion.selected): void {
  const el = textarea.value;
  const item = completion.items[index];
  if (!el || !item) return;
  const { from, to } = completion;
  closeCompletion();
  el.focus();
  el.setSelectionRange(from, Math.min(to, el.value.length));
  suppressCompletion = true;
  try {
    insertText(item.insertText);
  } finally {
    suppressCompletion = false;
  }
  if (item.caretOffset) {
    const caret = el.selectionStart - item.caretOffset;
    el.setSelectionRange(caret, caret);
  }
}

/**
 * The mouse selects an item only when it really moves. When the list appears under a resting
 * pointer, the browser reports a "move" with no movement: the keyboard selection is kept.
 */
function hoverItem(event: MouseEvent, index: number): void {
  if (event.movementX === 0 && event.movementY === 0) return;
  completion.selected = index;
}

function moveSelection(delta: number): void {
  const count = completion.items.length;
  completion.selected = (completion.selected + delta + count) % count;
  void nextTick(scrollSelectedIntoView);
}

function scrollSelectedIntoView(): void {
  const item = popup.value?.children[completion.selected] as HTMLElement | undefined;
  item?.scrollIntoView({ block: 'nearest' });
}

let charWidthCache: { font: string; width: number } | null = null;
function charWidth(style: CSSStyleDeclaration): number {
  const font = `${style.fontSize} ${style.fontFamily}`;
  if (charWidthCache?.font === font) return charWidthCache.width;
  const context = document.createElement('canvas').getContext('2d');
  let width = 7.8;
  if (context) {
    context.font = font;
    width = context.measureText('M'.repeat(20)).width / 20 || width;
  }
  charWidthCache = { font, width };
  return width;
}

/** Places the popup under the start of the word being completed (above it when there is no room). */
function positionPopup(): void {
  const el = textarea.value;
  if (!el) return;
  const style = getComputedStyle(el);
  const before = el.value.slice(0, completion.from);
  const line = before.split('\n').length - 1;
  const column = before.slice(before.lastIndexOf('\n') + 1).replace(/\t/g, '  ').length;
  const lineHeight = parseFloat(style.lineHeight) || 20;
  const rect = el.getBoundingClientRect();
  const caretTop = rect.top + (parseFloat(style.paddingTop) || 0) + line * lineHeight - el.scrollTop;
  const caretLeft = rect.left + (parseFloat(style.paddingLeft) || 0) + column * charWidth(style) - el.scrollLeft;

  const wanted = Math.min(completion.items.length, 10) * ITEM_HEIGHT + 8;
  const below = window.innerHeight - (caretTop + lineHeight) - 8;
  const above = caretTop - 8;
  if (below >= Math.min(wanted, 140) || below >= above) {
    completion.top = caretTop + lineHeight + 2;
    completion.maxHeight = Math.max(60, Math.min(wanted, below));
  } else {
    completion.maxHeight = Math.max(60, Math.min(wanted, above));
    completion.top = caretTop - completion.maxHeight - 2;
  }
  completion.left = Math.max(8, Math.min(caretLeft - 30, window.innerWidth - POPUP_WIDTH - 8));
}

window.addEventListener('resize', closeCompletion);
onBeforeUnmount(() => window.removeEventListener('resize', closeCompletion));

/** Handles the popup keys. Returns `true` when the key was used. */
function completionKey(event: KeyboardEvent): boolean {
  if (!completion.open) return false;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  switch (event.key) {
    case 'ArrowDown':
      moveSelection(1);
      return true;
    case 'ArrowUp':
      moveSelection(-1);
      return true;
    case 'PageDown':
      moveSelection(Math.min(8, completion.items.length - 1 - completion.selected) || 1);
      return true;
    case 'PageUp':
      moveSelection(-Math.min(8, completion.selected) || -1);
      return true;
    case 'Enter':
    case 'Tab':
      if (!plain || event.shiftKey) return false;
      acceptCompletion();
      return true;
    case 'Escape':
      closeCompletion();
      event.stopPropagation();
      return true;
    case 'ArrowLeft':
    case 'ArrowRight':
    case 'Home':
    case 'End':
      closeCompletion();
      return false;
    default:
      return false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  const el = textarea.value;
  if (!el) return;

  if (completionKey(event)) {
    event.preventDefault();
    return;
  }
  if (props.completer && (event.ctrlKey || event.metaKey) && (event.key === ' ' || event.code === 'Space')) {
    event.preventDefault();
    void requestCompletion(true);
    return;
  }

  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    emit('run');
    return;
  }
  if (props.readonly) return;

  if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    insertText('  ');
    return;
  }

  if (event.key === 'Enter' && !event.shiftKey) {
    const lineStart = el.value.lastIndexOf('\n', el.selectionStart - 1) + 1;
    const indent = /^[ \t]*/.exec(el.value.slice(lineStart, el.selectionStart))?.[0] ?? '';
    if (indent) {
      event.preventDefault();
      insertText(`\n${indent}`);
    }
  }
}

defineExpose({
  /** The selected text, or an empty string. */
  getSelectedText(): string {
    const el = textarea.value;
    return el ? el.value.slice(el.selectionStart, el.selectionEnd) : '';
  },
  focus(): void {
    textarea.value?.focus();
  },
  /** Closes the suggestion popup if it is open. */
  closeCompletion,
});
</script>

<style scoped>
.code-editor {
  --code-font-size: 13px;
  --code-line-height: 20px;
  --code-padding: 10px;
  display: flex;
  flex: 1;
  min-height: 0;
  background: var(--bg-sunken);
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  line-height: var(--code-line-height);
}
.gutter {
  flex: none;
  min-width: 46px;
  margin: 0;
  /* Extra bottom space mirrors the textarea's horizontal scrollbar. */
  padding: var(--code-padding) 10px calc(var(--code-padding) + 12px) 8px;
  overflow: hidden;
  border-right: 1px solid var(--border);
  color: var(--text-faint);
  font: inherit;
  text-align: right;
  user-select: none;
}
.area {
  position: relative;
  flex: 1;
  min-width: 0;
}
.layer,
.input-layer {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: var(--code-padding) 12px;
  border: none;
  font: inherit;
  letter-spacing: normal;
  tab-size: 2;
  white-space: pre;
  word-wrap: normal;
  /* Both layers always reserve scrollbar space so their scroll ranges match. */
  overflow: scroll;
}
.layer {
  color: var(--text);
  pointer-events: none;
}
.layer::-webkit-scrollbar-thumb {
  background: transparent;
}
.layer code {
  font: inherit;
}
.input-layer {
  resize: none;
  outline: none;
  background: transparent;
  color: transparent;
  caret-color: var(--text);
  user-select: text;
}
.input-layer::placeholder {
  color: var(--text-faint);
}
.input-layer::selection {
  background: rgba(59, 130, 246, 0.35);
  color: transparent;
}

/* Autocompletion popup (teleported to <body>, so it is never clipped by panels). */
.completion {
  position: fixed;
  z-index: 3000;
  width: 360px;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--panel-raised);
  box-shadow: var(--shadow);
  font-family: var(--font-mono);
  font-size: 12.5px;
  list-style: none;
}
.completion-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 26px;
  padding: 0 8px 0 4px;
  border-radius: var(--radius-sm);
  color: var(--text);
  cursor: pointer;
  white-space: nowrap;
}
.completion-item.selected {
  background: var(--accent-soft);
}
.completion-item .label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.completion-item .detail {
  max-width: 45%;
  overflow: hidden;
  color: var(--text-faint);
  font-size: 11.5px;
  text-overflow: ellipsis;
}
.kind {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.18);
  color: #cbd5e1;
  font-family: var(--font-ui);
  font-size: 10.5px;
  font-weight: 800;
}
.kind-keyword {
  background: rgba(192, 132, 252, 0.18);
  color: #d8b4fe;
}
.kind-function {
  background: rgba(251, 191, 36, 0.16);
  color: #fcd34d;
}
.kind-table {
  background: rgba(45, 212, 191, 0.16);
  color: #5eead4;
}
.kind-view {
  background: rgba(167, 139, 250, 0.18);
  color: #c4b5fd;
}
.kind-column {
  background: rgba(96, 165, 250, 0.18);
  color: #93c5fd;
}
</style>
