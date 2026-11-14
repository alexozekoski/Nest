/**
 * Keeps track of open modals so that Escape only closes the top-most one.
 */
const stack: { token: number; close: () => void }[] = [];
let nextToken = 1;

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !stack.length) return;
  event.stopPropagation();
  stack[stack.length - 1].close();
}

export function pushModal(close: () => void): number {
  if (!stack.length) window.addEventListener('keydown', onKeydown, true);
  const token = nextToken++;
  stack.push({ token, close });
  return token;
}

export function popModal(token: number): void {
  const index = stack.findIndex((entry) => entry.token === token);
  if (index >= 0) stack.splice(index, 1);
  if (!stack.length) window.removeEventListener('keydown', onKeydown, true);
}
