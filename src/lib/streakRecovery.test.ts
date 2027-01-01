import { describe, expect, it, vi } from "vitest";
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
import { recoveryCountdown, recoveryResetAt } from "./streakRecovery";

describe("local Monday recovery reset", () => {
  it("resets at the next local Monday midnight", () => {
    const now = new Date(2027, 0, 1, 12);
    expect(recoveryResetAt(null, now)).toBe(new Date(2027, 0, 4).getTime());
  });
  it("starts a fresh week on Monday", () => {
    expect(recoveryResetAt(null, new Date(2027, 0, 4))).toBe(new Date(2027, 0, 11).getTime());
  });
  it("counts down to Monday rather than seven days from last use", () => {
    expect(recoveryCountdown(null, new Date(2027, 0, 3, 12).getTime())).toBe("Resets in 0d 12h 0m 0s");
  });
});
