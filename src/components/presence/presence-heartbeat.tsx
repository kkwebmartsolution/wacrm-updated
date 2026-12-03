"use client";

import { useEffect, useRef } from "react";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { HEARTBEAT_MS, IDLE_AFTER_MS, type StoredPresence } from "@/lib/presence";
import { createPresenceHeartbeat } from "@/lib/presence-heartbeat";

/**
 * PresenceHeartbeat — headless. Mount ONCE per signed-in dashboard tab
 * (in the dashboard shell, below the auth gate). Reports this tab's
 * presence to the `member_presence` table via the `touch_presence` RPC
 * roughly every HEARTBEAT_MS.
 *
 * The client only ever reports 'online' or 'away':
 *   - 'away'   when the tab is hidden, or no user input for IDLE_AFTER_MS
 *   - 'online' otherwise
 * It keeps heartbeating while away (so the row stays fresh, i.e. not
 * offline). When the tab closes the beats simply stop and viewers derive
 * 'offline' from staleness — no unreliable unload write needed.
 */
export function PresenceHeartbeat() {
  const { accountId, user, loading, profileLoading } = useAuth();
  const userId = user?.id;

  // 0 = "never recorded"; set on mount so we don't read the clock during
  // render (impure). Until the effect runs the tab counts as active.
  const lastActivityRef = useRef<number>(0);

  useEffect(() => {
    // Hold off until the account is known. Beating during the brief
    // window on a fresh signup — authed but profile/account row not yet
    // created — would make touch_presence raise "No account for caller"
    // and log a spurious error. The effect re-runs once accountId lands.
    if (!accountId || !userId || loading || profileLoading) return;

    const supabase = createClient();
    lastActivityRef.current = Date.now();

    const markActive = () => {
      lastActivityRef.current = Date.now();
    };

    const currentStatus = (): StoredPresence => {
      if (typeof document !== "undefined" && document.hidden) return "away";
      if (Date.now() - lastActivityRef.current > IDLE_AFTER_MS) return "away";
      return "online";
    };

    const heartbeat = createPresenceHeartbeat({
      userId,
      sessionUserId: async () => {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        return data.session?.user.id ?? null;
      },
      refreshSession: async () => {
        const { error } = await supabase.auth.refreshSession();
        if (error) throw error;
      },
      send: (status) => supabase.rpc("touch_presence", { p_status: status }),
      currentStatus,
      isOnline: () => navigator.onLine !== false,
      warn: (message) => console.warn("[PresenceHeartbeat]", message),
    });
    const beat = () => heartbeat.beat();

    // Activity listeners. `passive` so we never block scroll/input.
    const activityEvents: (keyof DocumentEventMap)[] = [
      "mousemove",
      "keydown",
      "pointerdown",
      "scroll",
    ];
    activityEvents.forEach((e) =>
      document.addEventListener(e, markActive, { passive: true }),
    );

    // Returning to the tab should beat promptly so a member flips
    // back to online without a 30s wait. A brief delay lets the OS
    // network stack settle after wake/reconnect (avoids spurious
    // "Failed to fetch" errors), and the debounce in beat() absorbs
    // visibilitychange + focus double-fires.
    let returnTimer: ReturnType<typeof setTimeout> | null = null;
    const onReturn = () => {
      if (!document.hidden) markActive();
      if (returnTimer) clearTimeout(returnTimer);
      returnTimer = setTimeout(() => {
        returnTimer = null;
        void beat();
      }, 250);
    };
    const onPageHide = () => {
      heartbeat.dispose();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("online", onReturn);
    window.addEventListener("pagehide", onPageHide);

    void beat();
    const interval = setInterval(() => void beat(), HEARTBEAT_MS);

    return () => {
      heartbeat.dispose();
      if (returnTimer) clearTimeout(returnTimer);
      clearInterval(interval);
      activityEvents.forEach((e) =>
        document.removeEventListener(e, markActive),
      );
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("online", onReturn);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [accountId, userId, loading, profileLoading]);

  return null;
}
