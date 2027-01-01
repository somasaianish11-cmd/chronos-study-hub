import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { localDay, recoveryWeek, addLocalDays, syncUserStreak, UserStreak, weeklyRecoveryLimit } from "@/lib/streaks";
import { LifeBuoy, Flame } from "lucide-react";
import { cn } from "@/lib/utils";

/** Automatic freezes preserve, rather than increase, the current streak. */
export default function StreakRecoveryBadge({ className }: { className?: string }) {
  const { user, isPro } = useAuth();
  const [row, setRow] = useState<UserStreak | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    if (!user) return;
    try {
      setRow(await syncUserStreak(user.id, isPro));
      setError(false);
    } catch {
      setError(true);
    }
  }, [user, isPro]);

  useEffect(() => {
    void load();
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    // Reconcile after midnight even when this screen stays open.
    let today = localDay();
    const interval = window.setInterval(() => {
      const day = localDay();
      if (day !== today) { today = day; void load(); }
    }, 1000);
    window.addEventListener("chronos:session-complete", load);
    window.addEventListener("chronos:streak-updated", load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("chronos:session-complete", load);
      window.removeEventListener("chronos:streak-updated", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const cap = weeklyRecoveryLimit(isPro);
  return (
    <section aria-label="Streak Recovery" className={cn("max-w-full space-y-1 text-xs", className)} aria-live="polite">
      {error ? <p className="text-destructive">Streak and recovery couldn't be updated. Please try again.</p> : !row ? (
        <p className="text-muted-foreground">Loading streak and recoveries…</p>
      ) : <>
        <div className="flex items-center gap-1.5 font-medium"><Flame className="w-3.5 h-3.5 text-accent" />{row.current_streak} {row.current_streak === 1 ? "day" : "days"} streak</div>
        <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-primary">
          <LifeBuoy className="w-3.5 h-3.5" />{row.remainingWeeklyRecoveries}/{cap} weekly recoveries remaining
        </div>
        <p className="text-muted-foreground">Automatic freezes keep your streak alive without adding days.</p>
        <p className="text-muted-foreground">Resets Monday, {addLocalDays(recoveryWeek(localDay()), 7)} (local time).</p>
      </>}
    </section>
  );
}
