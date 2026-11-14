import { api } from '@/api';
import type { AppEvent, ImportSummary, TransferCount, TransferImportSummary } from '@/shared/types';
import { useAppMode } from './useAppMode';
import { useConnections } from './useConnections';
import { useRequests } from './useRequests';
import { useSshCommands } from './useSshCommands';
import { useSshServers } from './useSshServers';
import { useToasts } from './useToasts';

/** "2 requests (1 new, 1 updated), 1 connection". */
export function describeImport(summary: ImportSummary): string {
  const part = (count: number, word: string, updated = 0, created = 0) =>
    count ? `${count} ${word}${count === 1 ? '' : 's'}${updated ? ` (${created} new, ${updated} updated)` : ''}` : '';
  const requests = summary.requests.created + summary.requests.updated;
  const connections = summary.connections.created + summary.connections.updated;
  return (
    [
      part(requests, 'request', summary.requests.updated, summary.requests.created),
      part(summary.collections.created, 'new collection'),
      part(connections, 'connection', summary.connections.updated, summary.connections.created),
    ]
      .filter(Boolean)
      .join(', ') || 'nothing changed'
  );
}

/** "3 requests (1 new, 2 updated), 1 SSH server". */
export function describeTransfer(summary: TransferImportSummary): string {
  const part = (c: TransferCount, word: string) => {
    const total = c.created + c.updated;
    if (!total) return '';
    const detail = c.updated && c.created ? ` (${c.created} new, ${c.updated} updated)` : c.updated ? ' (updated)' : '';
    return `${total} ${word}${total === 1 ? '' : 's'}${detail}`;
  };
  return (
    [
      part(summary.requests, 'request'),
      part(summary.collections, 'collection'),
      part(summary.connections, 'connection'),
      part(summary.sshServers, 'SSH server'),
    ]
      .filter(Boolean)
      .join(', ') || 'nothing'
  );
}

/**
 * JSON import from the renderer side: runs imports started in the UI and refreshes the
 * workspaces after imports done elsewhere (inbox folder, command line).
 */
export function useImports() {
  const connections = useConnections();
  const requests = useRequests();
  const toasts = useToasts();
  const { mode } = useAppMode();

  /** Reloads the affected data and shows what changed. */
  async function applySummary(summary: ImportSummary): Promise<void> {
    if (summary.connectionIds.length) {
      await connections.load();
      // Open sessions of updated connections are closed so the new settings apply.
      for (const id of summary.connectionIds) {
        if (connections.status[id] === 'connected') await connections.disconnect(id).catch(() => undefined);
      }
    }
    if (summary.requestIds.length) {
      await requests.reloadFromDisk();
      // Show the first imported request when the HTTP workspace is visible.
      if (mode.value === 'http') requests.openRequest(summary.requestIds[0]);
    }
    toasts.success(`Imported from ${summary.source}: ${describeImport(summary)}`);
    for (const warning of summary.warnings ?? []) toasts.info(warning);
  }

  async function importText(text: string, source = 'pasted JSON'): Promise<ImportSummary> {
    const summary = await api.imports.json(text, source);
    await applySummary(summary);
    return summary;
  }

  async function importFile(filePath: string): Promise<ImportSummary> {
    const summary = await api.imports.file(filePath);
    await applySummary(summary);
    return summary;
  }

  /** Imports an encrypted .nest export and refreshes every workspace it touched. */
  async function importNest(text: string, password: string | null, source: string): Promise<TransferImportSummary> {
    const summary = await api.transfer.importText(text, password);
    if (summary.requests.created + summary.requests.updated + summary.collections.created + summary.collections.updated) {
      await requests.reloadFromDisk();
    }
    if (summary.connectionIds.length) {
      await connections.load();
      for (const id of summary.connectionIds) {
        if (connections.status[id] === 'connected') await connections.disconnect(id).catch(() => undefined);
      }
    }
    if (summary.sshServerIds.length) {
      await useSshServers().load();
      useSshCommands().forget(summary.sshServerIds);
    }
    toasts.success(`Imported from ${source}: ${describeTransfer(summary)}`);
    return summary;
  }

  /** Handles events pushed by the main process. */
  async function handleEvent(event: AppEvent): Promise<void> {
    if (event.type === 'import-applied') await applySummary(event.summary);
    else if (event.type === 'import-failed') toasts.error(`Import of ${event.source} failed.\n${event.error}`);
  }

  return { importText, importFile, importNest, handleEvent };
}
