/** Shared prop types of the common components. */

/** One entry of the `TabBar` component. */
export interface TabItem {
  id: string;
  title: string;
  tooltip?: string;
  icon?: string;
  /** Short label shown before the title, e.g. an HTTP method. */
  badge?: string;
  badgeClass?: string;
  /** Shows a dot instead of the close button when there are unsaved changes. */
  dirty?: boolean;
  /** Connection color. */
  color?: string;
}

/** One entry of the `ContextMenu` component. */
export interface MenuItem {
  label?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  /** Renders a divider instead of an item. */
  separator?: boolean;
  action?: () => void | Promise<void>;
}

/** One suggestion of the `CodeEditor` autocompletion. */
export interface CompletionItem {
  label: string;
  /** Text that replaces the word at the caret. */
  insertText: string;
  /** keyword, function, table, view, column, schema... (sets the badge). */
  kind: string;
  detail?: string;
  /** Moves the caret back this many characters after inserting (e.g. 1 to land inside "()"). */
  caretOffset?: number;
}

/** Suggestions for the text range `from`–`to` (the word being typed). */
export interface CompletionList {
  from: number;
  to: number;
  items: CompletionItem[];
}

/** Computes suggestions; `explicit` is true when the user pressed Ctrl+Space. */
export type Completer = (text: string, cursor: number, explicit: boolean) => CompletionList | null | Promise<CompletionList | null>;
