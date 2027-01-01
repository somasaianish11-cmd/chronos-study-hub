import { supabase } from "@/integrations/supabase/client";
import { addLocalDays, localDay, recoveryWeek } from "@/lib/streaks";

export interface RecoveryLog {
  id: string;
  user_id: string;
  recovered_date: string;
  days_restored: number;
  used_at: string;
}

/** Weekly allowance resets at local midnight on Monday, not last-use + 7 days. */
export function recoveryResetAt(_usedAt: string | null, now = new Date()): number {
  return new Date(addLocalDays(recoveryWeek(localDay(now)), 7) + "T00:00:00").getTime();
}

export function recoveryCountdown(_usedAt: string | null, now: number): string {
  const remaining = Math.max(0, Math.ceil((recoveryResetAt(null, new Date(now)) - now) / 1000));
  const days = Math.floor(remaining / 86400);
  const hours = Math.floor((remaining % 86400) / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const seconds = remaining % 60;
  return `Resets in ${days}d ${hours}h ${minutes}m ${seconds}s`;
}

/** Historical manual recoveries remain readable; weekly allowance uses the streak row. */
export async function fetchRecoveryLogs(userId: string): Promise<RecoveryLog[]> {
  const { data, error } = await (supabase as any)
    .from("streak_recovery_logs")
    .select("id, user_id, recovered_date, days_restored, used_at")
    .eq("user_id", userId)
    .order("used_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}
