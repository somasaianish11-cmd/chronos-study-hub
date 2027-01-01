import { supabase } from "@/integrations/supabase/client";

export const STREAK_TABLE = "user_streaks";

/**
 * The only columns user_streaks has that we are allowed to write.
 * Sending anything else (e.g. last_recovery_used_at, longest_streak) makes
 * PostgREST fail with a 400 schema-cache error.
 */
export type StreakWrite = {
  user_id: string;
  current_streak: number;
  last_active_day: string | null;
  freeze_count: number;
};

/** Read shape. longest_streak is display-only and never sent back to the database. */
export type UserStreak = StreakWrite & {
  longest_streak: number;
  streak_freezes_available?: number;
  last_recovery_used_at?: string | null;
  updated_at?: string | null;
  remainingWeeklyRecoveries?: number;
};

const WRITE_KEYS: (keyof StreakWrite)[] = [
  "user_id",
  "current_streak",
  "last_active_day",
  "freeze_count",
];

/** Local calendar day as YYYY-MM-DD. */
export const localDay = (d: Date = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const toInt = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/**
 * Keep only the four columns user_streaks actually accepts and coerce their
 * types, so an extra or mis-typed field can never trigger a 400 schema mismatch.
 */
export function sanitizeStreakPayload(input: Partial<Record<string, unknown>>): Partial<StreakWrite> {
  const out: Partial<StreakWrite> = {};
  for (const key of WRITE_KEYS) {
    if (!(key in input) || input[key] === undefined) continue;
    const v = input[key];
    switch (key) {
      case "user_id":
        if (typeof v === "string" && v.trim()) out.user_id = v.trim();
        break;
      case "current_streak":
      case "freeze_count":
        out[key] = toInt(v);
        break;
      case "last_active_day":
        out.last_active_day = isDay(v) ? (v as string) : null;
        break;
    }
  }
  return out;
}

/** Normalise a raw row (nulls / missing columns) into a safe UserStreak. */
export function normalizeStreak(row: any, userId: string): UserStreak {
  const current = toInt(row?.current_streak);
  return {
    user_id: userId,
    current_streak: current,
    longest_streak: toInt(row?.longest_streak) || current,
    last_active_day: isDay(row?.last_active_day) ? row.last_active_day : null,
    freeze_count: toInt(row?.freeze_count ?? row?.streak_freezes_available),
    streak_freezes_available: row?.streak_freezes_available == null ? undefined : toInt(row.streak_freezes_available),
    last_recovery_used_at: typeof row?.last_recovery_used_at === "string" ? row.last_recovery_used_at : null,
    updated_at: typeof row?.updated_at === "string" ? row.updated_at : null,
  };
}

/**
 * Days missed between the last active day and today (exclusive of both).
 * last=yesterday or today -> 0. last=3 days ago -> 2 missed days.
 */
export function missedDays(lastActive: string | null, today: string = localDay()): number {
  if (!lastActive) return 0;
  const a = new Date(lastActive + "T00:00:00").getTime();
  const b = new Date(today + "T00:00:00").getTime();
  const diff = Math.round((b - a) / 86400000);
  return Math.max(0, diff - 1);
}

export const yesterdayOf = (today: string = localDay()) => {
  const d = new Date(today + "T00:00:00");
  d.setDate(d.getDate() - 1);
  return localDay(d);
};

export async function fetchUserStreak(userId: string): Promise<UserStreak | null> {
  const { data, error } = await (supabase as any)
    .from(STREAK_TABLE)
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message || "Could not load streak");
  }
  return data ? normalizeStreak(data, userId) : null;
}

/** Calendar arithmetic uses date-only keys, not elapsed hours (DST-safe). */
export const addLocalDays = (day: string, days: number) => {
  const date = new Date(day + "T12:00:00");
  date.setDate(date.getDate() + days);
  return localDay(date);
};

export const recoveryWeek = (day: string) => {
  const weekday = new Date(day + "T12:00:00").getDay();
  return addLocalDays(day, -((weekday + 6) % 7));
};

export const weeklyRecoveryLimit = (isPro: boolean) => isPro ? 4 : 1;

export function remainingWeeklyRecoveries(row: StreakWrite, isPro: boolean, today = localDay()) {
  const cap = weeklyRecoveryLimit(isPro);
  return !row.last_active_day || recoveryWeek(row.last_active_day) < recoveryWeek(today)
    ? cap : Math.min(cap, row.freeze_count);
}

/** last_active_day is the last covered day: completion OR automatic freeze.
 * Process only fully missed days (never today). A freeze never adds a streak day.
 */
export function calculateStreak(
  existing: StreakWrite | null, userId: string, isPro: boolean,
  today = localDay(), completed = false,
): StreakWrite {
  const cap = weeklyRecoveryLimit(isPro);
  const row: StreakWrite = existing ? { ...sanitizeStreakPayload(existing) } as StreakWrite : {
    user_id: userId, current_streak: 0, last_active_day: null, freeze_count: cap,
  };
  if (row.last_active_day && row.last_active_day >= today) return row;
  let previous = row.last_active_day;
  let remaining = Math.min(cap, row.freeze_count);
  let streak = row.current_streak;
  if (previous) {
    const yesterday = addLocalDays(today, -1);
    for (let day = addLocalDays(previous, 1); day <= yesterday; day = addLocalDays(day, 1)) {
      if (recoveryWeek(day) !== recoveryWeek(previous)) remaining = cap;
      if (streak > 0) {
        if (remaining > 0) remaining -= 1;
        else streak = 0;
      }
      previous = day;
      // Once broken, subsequent missed days cannot consume freezes or revive it.
      if (streak === 0) {
        if (recoveryWeek(previous) !== recoveryWeek(yesterday)) remaining = cap;
        previous = yesterday;
        break;
      }
    }
  }
  if (completed) {
    if (!previous || recoveryWeek(previous) !== recoveryWeek(today)) remaining = cap;
    streak += 1;
    previous = today;
  }
  return { user_id: userId, current_streak: streak, last_active_day: previous, freeze_count: remaining };
}

/** Compare-and-set prevents two tabs/devices from counting or freezing twice.
 * Only the existing four writable columns are sent; no RPC/schema changes.
 */
export async function syncUserStreak(userId: string, isPro = false, completed = false): Promise<UserStreak> {
  const today = localDay();
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = await fetchUserStreak(userId);
    const next = calculateStreak(existing, userId, isPro, today, completed);
    const withRemaining = (row: UserStreak) => ({ ...row, remainingWeeklyRecoveries: remainingWeeklyRecoveries(row, isPro, today) });
    if (existing && ["current_streak", "last_active_day", "freeze_count"].every(key => existing[key] === next[key])) {
      return withRemaining(existing);
    }
    let query: any;
    if (existing) {
      query = (supabase as any).from(STREAK_TABLE).update(sanitizeStreakPayload(next))
        .eq("user_id", userId).eq("current_streak", existing.current_streak).eq("freeze_count", existing.freeze_count);
      query = existing.last_active_day === null ? query.is("last_active_day", null) : query.eq("last_active_day", existing.last_active_day);
    } else {
      query = (supabase as any).from(STREAK_TABLE).insert(sanitizeStreakPayload(next));
    }
    const { data, error } = await query.select("*").maybeSingle();
    if (error) {
      if (!existing && error.code === "23505") continue;
      throw new Error(error.message || "Could not save streak");
    }
    if (!data) continue; // Another device won; re-read rather than overwrite it.
    const result = withRemaining(normalizeStreak(data, userId));
    window.dispatchEvent(new Event("chronos:streak-updated"));
    return result;
  }
  throw new Error("Streak changed on another device. Please try again.");
}

export async function applySessionStreak(userId: string, isPro = false): Promise<void> {
  await syncUserStreak(userId, isPro, true);
}
