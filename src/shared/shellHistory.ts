/**
 * Helpers to recognize the command typed at a shell prompt, from the text on the screen.
 * Used by the SSH terminal to remember commands (see SshTerminalTab.vue).
 */

/** A shell prompt ends with `$`, `#`, `%`, `>` or a common prompt glyph, plus optional spaces. */
const PROMPT_END = /[$#%>❯➜λ»]\s*$/;

/** `true` when `text` (the screen text before the cursor) looks like the end of a shell prompt. */
export function looksLikePrompt(text: string): boolean {
  return PROMPT_END.test(text);
}

/**
 * Extracts the command from a finished line, given the prompt that was on screen when the
 * user started typing. Returns `null` when nothing should be remembered: no prompt, the line
 * changed in an unexpected way, an empty command, or a command starting with a space (bash's
 * `ignorespace` convention for "do not save this").
 */
export function commandFromLine(prompt: string, line: string): string | null {
  if (!prompt.trim() || !looksLikePrompt(prompt)) return null;
  const finished = line.replace(/\s+$/, '');
  if (!finished.startsWith(prompt)) return null;
  const command = finished.slice(prompt.length);
  if (!command.trim() || /^\s/.test(command)) return null;
  return command;
}
