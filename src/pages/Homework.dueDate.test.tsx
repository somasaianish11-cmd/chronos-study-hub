import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { state, auth } = vi.hoisted(() => ({
  state: {
    tables: {} as Record<string, any[]>,
    deletes: 0,
  },
  auth: { user: { id: "u1" }, isPro: false },
}));

vi.mock("@/integrations/supabase/client", () => {
  const mkChain = (table: string): any => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      insert: () => chain,
      update: () => chain,
      delete: () => { state.deletes += 1; return chain; },
      then: (resolve: any, reject?: any) =>
        Promise.resolve({ data: state.tables[table] || [], error: null }).then(resolve, reject),
    };
    return chain;
  };
  return { supabase: { from: (table: string) => mkChain(table) } };
});

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/components/UpgradeModal", () => ({ default: () => null }));

import Homework from "./Homework";
import { localDateKey } from "@/lib/homework";

const dateOffset = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDateKey(date);
};

beforeEach(() => {
  state.deletes = 0;
  state.tables = {
    subjects: [],
    homework: [
      { id: "overdue", title: "Overdue assignment", due_date: dateOffset(-1), completed: false },
      { id: "today", title: "Today assignment", due_date: dateOffset(0), completed: false },
      { id: "future", title: "Future assignment", due_date: dateOffset(1), completed: false },
      { id: "completed-overdue", title: "Completed overdue assignment", due_date: dateOffset(-1), completed: true },
    ],
  };
});

describe("Homework due-date filtering", () => {
  it("hides overdue assignments from the list without deleting their rows", async () => {
    render(<Homework />);

    await screen.findByText("Today assignment");

    expect(screen.getByText("Future assignment")).toBeInTheDocument();
    expect(screen.queryByText("Overdue assignment")).toBeNull();
    expect(screen.queryByText("Completed overdue assignment")).toBeNull();
    expect(state.deletes).toBe(0);
  });
});
