/**
 * Event helpers used from templates (keeps TypeScript casts out of template expressions).
 */

/** Value of the input / select / textarea that fired the event. */
export function inputValue(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
}

/** Checked state of the checkbox that fired the event. */
export function inputChecked(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}
