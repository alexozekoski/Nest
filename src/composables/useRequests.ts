import { computed, reactive, ref, toRaw } from 'vue';
import { api } from '@/api';
import { createRequest, normalizeRequest } from '@/components/http/httpDefaults';
import type { HttpRequestDefinition, HttpResponseData, RequestCollection, RequestStore } from '@/shared/types';
import { createId } from '@/utils/id';

/** An open request: an editable draft plus the last response. */
export interface RequestTab {
  /** Same as the request id. */
  id: string;
  draft: HttpRequestDefinition;
  response: HttpResponseData | null;
  error: string | null;
  sending: boolean;
  executionId: string | null;
}

const store = reactive<RequestStore>({ collections: [], requests: [] });
const tabs = ref<RequestTab[]>([]);
const activeId = ref<string | null>(null);
const loaded = ref(false);

const activeTab = computed(() => tabs.value.find((t) => t.id === activeId.value) ?? null);

/** Deep copy of plain JSON data (requests contain only JSON-safe values). */
function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(toRaw(value))) as T;
}

function getRequest(id: string): HttpRequestDefinition | undefined {
  return store.requests.find((r) => r.id === id);
}

function getTab(id: string): RequestTab | undefined {
  return tabs.value.find((t) => t.id === id);
}

/** `true` when the draft differs from the saved request. */
function isDirty(tab: RequestTab): boolean {
  const saved = getRequest(tab.id);
  return !saved || JSON.stringify(tab.draft) !== JSON.stringify(saved);
}

async function persist(): Promise<void> {
  await api.requests.save({ collections: store.collections, requests: store.requests });
}

async function load(): Promise<void> {
  const data = await api.requests.load();
  store.collections = data.collections;
  store.requests = data.requests.map((r) => normalizeRequest(r));
  loaded.value = true;
}

/**
 * Re-reads requests from disk after an external change (JSON import). Open tabs without
 * local edits follow the new saved version; tabs with unsaved edits keep their draft.
 */
async function reloadFromDisk(): Promise<void> {
  const before = new Map(store.requests.map((r) => [r.id, JSON.stringify(r)]));
  await load();
  for (const tab of tabs.value) {
    const fresh = getRequest(tab.id);
    if (fresh && JSON.stringify(tab.draft) === before.get(tab.id)) tab.draft = clone(fresh);
  }
}

/* ------------------------------- Collections ------------------------------ */

async function createCollection(name: string): Promise<RequestCollection> {
  const collection: RequestCollection = { id: createId(), name, createdAt: new Date().toISOString() };
  store.collections.push(collection);
  await persist();
  return collection;
}

async function renameCollection(id: string, name: string): Promise<void> {
  const collection = store.collections.find((c) => c.id === id);
  if (!collection) return;
  collection.name = name;
  await persist();
}

/** Deletes a collection and every request inside it. */
async function deleteCollection(id: string): Promise<void> {
  const removed = store.requests.filter((r) => r.collectionId === id).map((r) => r.id);
  store.collections = store.collections.filter((c) => c.id !== id);
  store.requests = store.requests.filter((r) => r.collectionId !== id);
  for (const requestId of removed) closeTab(requestId);
  await persist();
}

/* -------------------------------- Requests -------------------------------- */

function openRequest(id: string): void {
  if (!getTab(id)) {
    const request = getRequest(id);
    if (!request) return;
    tabs.value.push({ id, draft: clone(request), response: null, error: null, sending: false, executionId: null });
  }
  activeId.value = id;
}

async function newRequest(collectionId: string | null): Promise<HttpRequestDefinition> {
  const request = createRequest(collectionId);
  store.requests.push(request);
  await persist();
  openRequest(request.id);
  return request;
}

/** Writes the draft of an open tab back to the saved request. */
async function saveTab(id: string): Promise<void> {
  const tab = getTab(id);
  if (!tab) return;
  tab.draft.updatedAt = new Date().toISOString();
  tab.draft.name = tab.draft.name.trim() || 'Untitled request';
  const copy = clone(tab.draft);
  const index = store.requests.findIndex((r) => r.id === id);
  if (index >= 0) store.requests.splice(index, 1, copy);
  else store.requests.push(copy);
  await persist();
}

async function renameRequest(id: string, name: string): Promise<void> {
  const request = getRequest(id);
  if (!request) return;
  request.name = name;
  const tab = getTab(id);
  if (tab) tab.draft.name = name;
  await persist();
}

async function duplicateRequest(id: string): Promise<void> {
  const source = getTab(id)?.draft ?? getRequest(id);
  if (!source) return;
  const now = new Date().toISOString();
  const copy: HttpRequestDefinition = { ...clone(source), id: createId(), name: `${source.name} copy`, createdAt: now, updatedAt: now };
  const index = store.requests.findIndex((r) => r.id === id);
  store.requests.splice(index + 1, 0, copy);
  await persist();
  openRequest(copy.id);
}

async function deleteRequest(id: string): Promise<void> {
  store.requests = store.requests.filter((r) => r.id !== id);
  closeTab(id);
  await persist();
}

/** Adds a complete request (assistant bridge). Nothing changes if it cannot be saved. */
async function addRequest(request: HttpRequestDefinition, open = false): Promise<void> {
  store.requests.push(clone(request));
  try {
    await persist();
  } catch (error) {
    store.requests = store.requests.filter((r) => r.id !== request.id);
    throw error;
  }
  if (open) openRequest(request.id);
}

/**
 * Replaces a saved request (assistant bridge). An open tab without unsaved edits shows the new
 * version; returns `false` when the tab has unsaved edits, which are kept as they are.
 */
async function replaceRequest(request: HttpRequestDefinition): Promise<boolean> {
  const index = store.requests.findIndex((r) => r.id === request.id);
  if (index < 0) throw new Error(`No request with id "${request.id}".`);
  const previous = store.requests[index];
  store.requests.splice(index, 1, clone(request));
  try {
    await persist();
  } catch (error) {
    const at = store.requests.findIndex((r) => r.id === request.id);
    if (at >= 0) store.requests.splice(at, 1, previous);
    throw error;
  }
  const tab = getTab(request.id);
  if (!tab) return true;
  if (JSON.stringify(tab.draft) !== JSON.stringify(previous)) return false;
  tab.draft = clone(request);
  return true;
}

function closeTab(id: string): void {
  const index = tabs.value.findIndex((t) => t.id === id);
  if (index < 0) return;
  const tab = tabs.value[index];
  if (tab.executionId) void api.http.cancel(tab.executionId);
  tabs.value.splice(index, 1);
  if (activeId.value === id) activeId.value = (tabs.value[index] ?? tabs.value[index - 1])?.id ?? null;
}

/* --------------------------------- Sending -------------------------------- */

async function send(id: string): Promise<void> {
  const tab = getTab(id);
  if (!tab || tab.sending) return;
  const executionId = createId();
  const { method, url, headers, body, auth, settings } = tab.draft;

  tab.sending = true;
  tab.executionId = executionId;
  tab.error = null;
  try {
    tab.response = await api.http.send({ executionId, method, url, headers, body, auth, settings });
  } catch (error) {
    tab.response = null;
    tab.error = error instanceof Error ? error.message : String(error);
  } finally {
    tab.sending = false;
    tab.executionId = null;
  }
}

async function cancel(id: string): Promise<void> {
  const tab = getTab(id);
  if (tab?.executionId) await api.http.cancel(tab.executionId);
}

/** Collections, saved requests and open request tabs of the HTTP workspace. */
export function useRequests() {
  return {
    store,
    tabs,
    activeId,
    activeTab,
    loaded,
    load,
    reloadFromDisk,
    getRequest,
    isDirty,
    createCollection,
    renameCollection,
    deleteCollection,
    openRequest,
    newRequest,
    saveTab,
    renameRequest,
    duplicateRequest,
    deleteRequest,
    addRequest,
    replaceRequest,
    closeTab,
    send,
    cancel,
  };
}
