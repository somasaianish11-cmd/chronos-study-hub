import { describe, expect, it } from "vitest";
import { isHomeworkPastDue, isUpcomingHomework, localDateKey } from "./homework";

describe("homework due-date rules", () => {
  it("uses the local calendar date", () => {
    expect(localDateKey(new Date(2026, 0, 15, 23, 30))).toBe("2026-01-15");
  });

  it("marks only dates strictly before today as past due", () => {
    expect(isHomeworkPastDue("2026-01-14", "2026-01-15")).toBe(true);
    expect(isHomeworkPastDue("2026-01-15", "2026-01-15")).toBe(false);
    expect(isHomeworkPastDue("2026-01-16", "2026-01-15")).toBe(false);
  });

  it("keeps only incomplete, non-overdue assignments in the Dashboard alert", () => {
    expect(isUpcomingHomework({ due_date: "2026-01-15", completed: false }, "2026-01-15")).toBe(true);
    expect(isUpcomingHomework({ due_date: "2026-01-14", completed: false }, "2026-01-15")).toBe(false);
    expect(isUpcomingHomework({ due_date: "2026-01-16", completed: true }, "2026-01-15")).toBe(false);
  });
});
