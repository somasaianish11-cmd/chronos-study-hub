import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { calculateStreak, remainingWeeklyRecoveries, StreakWrite } from "./streaks";

const row = (day: string, freezes: number): StreakWrite => ({
  user_id: "u1", current_streak: 5, last_active_day: day, freeze_count: freezes,
});

describe("weekly automatic recovery rules", () => {
  it("increments on consecutive days and ignores same-day duplicate completions", () => {
    const first = calculateStreak(row("2027-01-04", 1), "u1", false, "2027-01-05", true);
    expect(first.current_streak).toBe(6);
    expect(calculateStreak(first, "u1", false, "2027-01-05", true)).toEqual(first);
  });
  it("preserves Basic streak on one miss and resets on the second miss", () => {
    const first = calculateStreak(row("2027-01-04", 1), "u1", false, "2027-01-06");
    expect(first.current_streak).toBe(5);
    expect(first.freeze_count).toBe(0);
    expect(calculateStreak(first, "u1", false, "2027-01-07").current_streak).toBe(0);
  });
  it("preserves Pro streak on four misses and resets on the fifth miss", () => {
    const first = calculateStreak(row("2027-01-04", 4), "u1", true, "2027-01-09");
    expect(first.current_streak).toBe(5);
    expect(first.freeze_count).toBe(0);
    expect(calculateStreak(first, "u1", true, "2027-01-10").current_streak).toBe(0);
  });
  it("refills at Monday without incrementing or consuming a recovery for today", () => {
    const first = row("2027-01-10", 0);
    expect(remainingWeeklyRecoveries(first, true, "2027-01-11")).toBe(4);
    expect(calculateStreak(first, "u1", true, "2027-01-11").current_streak).toBe(5);
  });
});
