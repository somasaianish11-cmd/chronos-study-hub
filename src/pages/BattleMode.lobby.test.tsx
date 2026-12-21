import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  room: null as any,
  realtime: null as ((payload: { new: any }) => void) | null,
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "host-user", email: "host@example.com", user_metadata: {} },
    isPro: true,
    loading: false,
  }),
}));

vi.mock("@/integrations/supabase/client", () => {
  const makeQuery = () => {
    const query: any = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: mockState.room, error: null }),
      insert: (row: any) => {
        mockState.room = {
          id: "room-1",
          guest_user_id: null,
          guest_name: null,
          guest_progress: 0,
          host_progress: 0,
          ...row,
        };
        return query;
      },
      single: async () => ({ data: { id: "room-1" }, error: null }),
      update: () => query,
      then: (resolve: any, reject?: any) =>
        Promise.resolve({ data: [], error: null }).then(resolve, reject),
    };
    return query;
  };

  const channel: any = {
    on: (_event: string, _filter: unknown, callback: (payload: { new: any }) => void) => {
      mockState.realtime = callback;
      return channel;
    },
    subscribe: () => channel,
  };

  return {
    supabase: {
      from: () => makeQuery(),
      channel: () => channel,
      removeChannel: () => {},
    },
  };
});

vi.mock("react-router-dom", () => ({
  Navigate: () => null,
  useNavigate: () => () => {},
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import BattleMode from "./BattleMode";

async function createHostRoom() {
  render(<BattleMode />);
  fireEvent.click(screen.getByText("Room Code"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Waiting for a player to join…");
  expect(screen.getByRole("button", { name: "Enter the arena" })).toBeDisabled();
}

beforeEach(() => {
  mockState.room = null;
  mockState.realtime = null;
});

describe("Battle Mode host lobby", () => {
  it("shows a joined guest immediately from the Realtime update", async () => {
    await createHostRoom();
    await waitFor(() => expect(mockState.realtime).toBeTypeOf("function"));

    mockState.room = {
      ...mockState.room,
      guest_user_id: "guest-user",
      guest_name: "Mira",
    };
    act(() => mockState.realtime?.({ new: mockState.room }));

    expect(await screen.findByText("Mira joined. You're ready to start.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enter the arena" })).toBeEnabled();
  });

  it("shows a joined guest from the two-second polling fallback", async () => {
    await createHostRoom();
    mockState.room = {
      ...mockState.room,
      guest_user_id: "guest-user",
      guest_name: "Kai",
    };

    await waitFor(
      () => expect(screen.getByRole("button", { name: "Enter the arena" })).toBeEnabled(),
      { timeout: 3500 },
    );
    expect(screen.getByText("Kai joined. You're ready to start.")).toBeInTheDocument();
  });
});