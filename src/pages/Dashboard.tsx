import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Flame, BookOpen, Trophy, Calendar, Timer as TimerIcon, GraduationCap, Check, Undo2 } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { format, startOfWeek, endOfWeek } from "date-fns";
import StreakRecoveryBadge from "@/components/StreakRecoveryBadge";
import { syncUserStreak } from "@/lib/streaks";
import { isUpcomingHomework } from "@/lib/homework";

// Today-only dismissal for the dashboard timetable widget.
// Keyed by the local calendar day, so a new day automatically starts clean.
const DISMISS_PREFIX = "chronos:timetable-dismissed:";

const localDayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const readDismissed = (): string[] => {
  try {
    const raw = window.localStorage.getItem(DISMISS_PREFIX + localDayKey());
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

const writeDismissed = (ids: string[]) => {
  try {
    window.localStorage.setItem(DISMISS_PREFIX + localDayKey(), JSON.stringify(ids));
  } catch {
    // Storage unavailable (private mode / quota): dismissal simply won't persist.
  }
};

export default function Dashboard() {
  const { user, isPro } = useAuth();
  const [streak, setStreak] = useState(0);
  const [upcomingHw, setUpcomingHw] = useState<any[]>([]);
  const [todaySlots, setTodaySlots] = useState<any[]>([]);
  const [weekMinutes, setWeekMinutes] = useState(0);
  const [leaders, setLeaders] = useState<any[]>([]);
  const [nextExam, setNextExam] = useState<any>(null);
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed());
  const [showCleared, setShowCleared] = useState(false);

  useEffect(() => {
    if (!user) return;
    const load = async () => {
      const today = localDayKey();
      const dow = new Date().getDay();

      const [{ data: s }, { data: hw }, { data: slots }, { data: sessions }, { data: exam }] = await Promise.all([
        syncUserStreak(user.id, isPro).then(data => ({ data })).catch(() => ({ data: null })),
        supabase.from("homework").select("*, subjects(name, color)").eq("user_id", user.id).gte("due_date", today).eq("completed", false).order("due_date"),
        supabase.from("timetable_slots").select("*, subjects(name, color)").eq("user_id", user.id).eq("day_of_week", dow).order("start_time"),
        supabase.from("study_sessions").select("duration_minutes, completed_at").eq("user_id", user.id).gte("completed_at", startOfWeek(new Date(), { weekStartsOn: 1 }).toISOString()).lte("completed_at", endOfWeek(new Date(), { weekStartsOn: 1 }).toISOString()),
        supabase.from("exams").select("*, subjects(name)").eq("user_id", user.id).gte("exam_date", today).order("exam_date").limit(1).maybeSingle(),
      ]);

      setStreak(Number((s as any)?.current_streak) || 0);
      setUpcomingHw((hw || []).filter((h: any) => isUpcomingHomework(h, today)));
      setTodaySlots(slots || []);
      // Re-read each load so the list clears itself when the local day rolls over.
      setDismissed(readDismissed());
      setWeekMinutes((sessions || []).reduce((sum, x: any) => sum + x.duration_minutes, 0));
      setNextExam(exam);

      // leaderboard top 5 (via SECURITY DEFINER rpc, aggregates all users)
      const { data: lb } = await supabase.rpc("weekly_leaderboard");
      const ranked = (lb || []).slice(0, 5).map((r: any) => ({
        id: r.user_id,
        minutes: Number(r.total_minutes) || 0,
        name: r.display_name || "Student",
      }));
      setLeaders(ranked);
    };
    load();
    const channel = supabase
      .channel(`dash-${user.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "study_sessions" }, () => load())
      .on("postgres_changes", { event: "*", schema: "public", table: "user_streaks", filter: `user_id=eq.${user.id}` }, () => load())
      .subscribe();
    // Refresh shared local-day streak state after activity completion.
    const onComplete = () => {
      [200, 800, 2000].forEach((ms) => window.setTimeout(() => void load(), ms));
    };

    window.addEventListener("chronos:session-complete", onComplete);
    const onStreakUpdated = () => void load();
    window.addEventListener("chronos:streak-updated", onStreakUpdated);
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      supabase.removeChannel(channel);
      window.removeEventListener("chronos:session-complete", onComplete);
      window.removeEventListener("chronos:streak-updated", onStreakUpdated);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, isPro]);

  const daysUntilExam = nextExam ? Math.ceil((new Date(nextExam.exam_date + "T00:00:00").getTime() - new Date(new Date().setHours(0, 0, 0, 0)).getTime()) / 86400000) : 0;
  const maxMin = Math.max(...leaders.map(l => l.minutes), 1);

  const dismissSlot = (id: string) => {
    const next = Array.from(new Set([...dismissed, id]));
    writeDismissed(next);
    setDismissed(next);
  };

  const restoreSlot = (id: string) => {
    const next = dismissed.filter(x => x !== id);
    writeDismissed(next);
    setDismissed(next);
  };

  const visibleSlots = todaySlots.filter(s => !dismissed.includes(s.id));
  const clearedSlots = todaySlots.filter(s => dismissed.includes(s.id));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">Welcome back 👋</h1>
          <p className="text-muted-foreground">Here's your day at a glance.</p>
        </div>
        <StreakRecoveryBadge />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard icon={Flame} label="Current streak" value={`${streak} ${streak === 1 ? "day" : "days"}`} accent="accent" />
        <StatCard icon={TimerIcon} label="This week" value={`${Math.floor(weekMinutes / 60)}h ${weekMinutes % 60}m`} />
        <StatCard icon={BookOpen} label="Upcoming" value={`${upcomingHw.length}`} />
        <StatCard icon={GraduationCap} label="Next exam" value={nextExam ? `${daysUntilExam}d` : "—"} sub={nextExam?.name} />
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="p-5 lg:col-span-2 bg-gradient-card border-border">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2"><Calendar className="w-4 h-4 text-primary" /><h2 className="font-semibold">Today's timetable</h2></div>
            <div className="flex items-center gap-1">
              {clearedSlots.length > 0 && visibleSlots.length > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setShowCleared(v => !v)}>
                  {showCleared ? "Hide cleared" : `Show cleared (${clearedSlots.length})`}
                </Button>
              )}
              <Link to="/timetable"><Button variant="ghost" size="sm">Edit</Button></Link>
            </div>
          </div>
          {todaySlots.length === 0 ? (
            <p className="text-sm text-muted-foreground py-8 text-center">No classes scheduled today.</p>
          ) : visibleSlots.length === 0 && !showCleared ? (
            <div className="py-6 text-center">
              <p className="text-sm text-muted-foreground">All done for today 🎉</p>
              <button onClick={() => setShowCleared(true)} className="mt-2 text-xs text-primary hover:underline">
                Show cleared ({clearedSlots.length})
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {visibleSlots.map(s => (
                <div key={s.id} className="flex items-center gap-3 p-3 rounded-lg bg-secondary/40">
                  <div className="w-1 h-10 rounded-full" style={{ background: s.subjects?.color || "#7c6ff7" }} />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-sm truncate">{s.subjects?.name || "Subject"}</div>
                    <div className="text-xs text-muted-foreground">{s.start_time?.slice(0, 5)} – {s.end_time?.slice(0, 5)}</div>
                  </div>
                  <button
                    onClick={() => dismissSlot(s.id)}
                    title="Done for today"
                    aria-label={`Mark ${s.subjects?.name || "class"} as done for today`}
                    className="shrink-0 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-accent/10 hover:text-accent"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                </div>
              ))}
              {showCleared && clearedSlots.map(s => (
                <div key={s.id} className="flex items-center gap-3 p-3 rounded-lg bg-secondary/20 opacity-70">
                  <div className="w-1 h-10 rounded-full" style={{ background: s.subjects?.color || "#7c6ff7" }} />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-sm truncate line-through">{s.subjects?.name || "Subject"}</div>
                    <div className="text-xs text-muted-foreground">{s.start_time?.slice(0, 5)} – {s.end_time?.slice(0, 5)}</div>
                  </div>
                  <button
                    onClick={() => restoreSlot(s.id)}
                    aria-label={`Show ${s.subjects?.name || "class"} again today`}
                    className="shrink-0 inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    <Undo2 className="w-3 h-3" /> Undo
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5 bg-gradient-card border-border">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2"><Trophy className="w-4 h-4 text-accent" /><h2 className="font-semibold">Leaderboard</h2></div>
            <Link to="/leaderboard"><Button variant="ghost" size="sm">All</Button></Link>
          </div>
          {leaders.length === 0 ? <p className="text-sm text-muted-foreground py-8 text-center">No data yet.</p> : (
            <div className="space-y-2">
              {leaders.map((l, i) => {
                const isMe = l.id === user?.id;
                return (
                  <div key={l.id} className={`flex items-center gap-3 p-2 rounded-lg ${isMe ? "bg-primary/10 border border-primary/30" : ""}`}>
                    <span className="text-sm font-bold text-muted-foreground w-5">#{i + 1}</span>
                    <div className="w-7 h-7 rounded-full bg-primary/20 text-primary text-xs font-semibold flex items-center justify-center">
                      {l.name.split(" ").map((n: string) => n[0]).join("").slice(0, 2).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm truncate">{l.name}{isMe && " (you)"}</div>
                      <div className="h-1 mt-1 rounded-full bg-secondary overflow-hidden"><div className="h-full gradient-primary" style={{ width: `${(l.minutes / maxMin) * 100}%` }} /></div>
                    </div>
                    <span className="text-xs text-muted-foreground tabular-nums">{l.minutes < 60 ? `${l.minutes}m` : `${Math.floor(l.minutes / 60)}h`}</span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <Card className="p-5 bg-gradient-card border-border">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2"><BookOpen className="w-4 h-4 text-primary" /><h2 className="font-semibold">Upcoming homework</h2></div>
          <Link to="/homework"><Button variant="ghost" size="sm">All</Button></Link>
        </div>
        {upcomingHw.length === 0 ? <p className="text-sm text-muted-foreground py-6 text-center">No upcoming homework 🎉</p> : (
          <div className="space-y-2">
            {upcomingHw.map(h => (
              <div key={h.id} className="flex items-center gap-3 p-3 rounded-lg bg-secondary/40">
                <div className="w-1 h-8 rounded-full" style={{ background: h.subjects?.color || "#7c6ff7" }} />
                <div className="flex-1">
                  <div className="text-sm font-medium">{h.title}</div>
                  <div className="text-xs text-muted-foreground">{h.subjects?.name || "—"} · due {format(new Date(h.due_date + "T00:00:00"), "MMM d")}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function StatCard({ icon: Icon, label, value, sub, accent }: any) {
  return (
    <Card className="p-4 bg-gradient-card border-border">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-muted-foreground">{label}</span>
        <Icon className={`w-4 h-4 ${accent === "accent" ? "text-accent" : "text-primary"}`} />
      </div>
      <div className="text-2xl font-bold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-muted-foreground truncate mt-1">{sub}</div>}
    </Card>
  );
}
