import { HEARTBEAT_MS, type StoredPresence } from './presence';

interface PresenceError {
  code?: string;
  message: string;
}

interface HeartbeatDependencies {
  userId: string;
  sessionUserId: () => Promise<string | null>;
  refreshSession: () => Promise<void>;
  send: (status: StoredPresence) => PromiseLike<{ error: PresenceError | null; status: number }>;
  currentStatus: () => StoredPresence;
  isOnline: () => boolean;
  warn: (message: string) => void;
  now?: () => number;
}

/** Single-flight, session-aware controller; failures never escape into event handlers. */
export function createPresenceHeartbeat(deps: HeartbeatDependencies) {
  const now = deps.now ?? Date.now;
  let disposed = false;
  let inFlight = false;
  let nextAttemptAt = 0;
  let failures = 0;
  let lastWarning = '';

  function failed(error: PresenceError) {
    if (disposed || !deps.isOnline()) return;
    failures++;
    nextAttemptAt = now() + Math.min(5 * 60_000, HEARTBEAT_MS * 2 ** Math.min(failures, 4));
    const missingSchema = ['PGRST202', 'PGRST205', '42P01', '42883'].includes(error.code ?? '');
    const isTransientNetwork = !error.code && !missingSchema;
    // A single network blip (tab sleep/wake, page reload, brief drop) backs off
    // and recovers quietly; only surface a warning if it persists across retries.
    if (isTransientNetwork && failures < 3) return;
    const message = missingSchema
      ? 'Presence setup is missing. Apply 024_member_presence.sql in Supabase.'
      : `Presence temporarily unavailable (${error.code || 'network'}): ${error.message}`;
    if (message !== lastWarning) {
      lastWarning = message;
      deps.warn(message);
    }
  }

  return {
    async beat() {
      if (disposed || inFlight || !deps.isOnline() || now() < nextAttemptAt) return;
      inFlight = true;
      nextAttemptAt = now() + 1_000;
      try {
        // Profile/account state can outlive a session during logout or token refresh.
        if (await deps.sessionUserId() !== deps.userId || disposed) return;
        let result = await deps.send(deps.currentStatus());
        if (disposed) return;
        if (result.status === 401) {
          // Retry only once after token renewal, never loop on a revoked session.
          await deps.refreshSession();
          if (await deps.sessionUserId() !== deps.userId || disposed) return;
          result = await deps.send(deps.currentStatus());
        }
        if (disposed) return;
        if (result.error) failed(result.error);
        else { failures = 0; lastWarning = ''; }
      } catch (error) {
        failed({ message: error instanceof Error ? error.message : 'Request failed' });
      } finally {
        inFlight = false;
      }
    },
    dispose() { disposed = true; },
  };
}
