import { ref } from 'vue';
import { api } from '@/api';
import { runBridgeCommand } from '@/bridge/handlers';
import type { AppEvent, BridgeActivity, BridgeReply, BridgeScope, BridgeStatus } from '@/shared/types';

/** Number of handled commands kept in the activity list. */
const MAX_ACTIVITY = 50;

const status = ref<BridgeStatus | null>(null);
const activity = ref<BridgeActivity[]>([]);

async function load(): Promise<void> {
  status.value = await api.bridge.status();
}

async function configure(changes: { enabled?: boolean; scopes?: Partial<Record<BridgeScope, boolean>> }): Promise<void> {
  status.value = await api.bridge.configure(changes);
}

/** Runs a command sent by the main process and answers it. */
async function handleRequest(requestId: string, command: string, args: unknown): Promise<void> {
  let reply: BridgeReply;
  try {
    reply = { ok: true, data: (await runBridgeCommand(command, args)) ?? null };
  } catch (error) {
    reply = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  try {
    await api.bridge.reply(requestId, reply);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await api.bridge.reply(requestId, { ok: false, error: `The answer could not be sent: ${message}` }).catch(() => undefined);
  }
}

/** Handles bridge events. Returns `true` when the event was a bridge event. */
function handleEvent(event: AppEvent): boolean {
  switch (event.type) {
    case 'bridge-request':
      void handleRequest(event.requestId, event.command, event.args);
      return true;
    case 'bridge-activity':
      activity.value = [event.activity, ...activity.value].slice(0, MAX_ACTIVITY);
      return true;
    case 'bridge-status':
      status.value = event.status;
      return true;
    default:
      return false;
  }
}

/** The assistant bridge: on/off state, areas, recent activity and command handling. */
export function useBridge() {
  return { status, activity, load, configure, handleEvent };
}
