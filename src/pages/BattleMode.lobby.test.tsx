import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  room: null as any,
  realtime: null as ((payload: { new: any }) => void) | null,
  authUserId: "host-user" as string | null,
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
      update: (patch: any) => {
        if (mockState.room) mockState.room = { ...mockState.room, ...patch };
        return query;
      },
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
      auth: {
        getUser: async () => ({
          data: {
            user: mockState.authUserId
              ? { id: mockState.authUserId, email: `${mockState.authUserId}@example.com`, user_metadata: {} }
              : null,
          },
          error: null,
        }),
      },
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
import { toast } from "sonner";

async function createHostRoom() {
  render(<BattleMode />);
  fireEvent.click(screen.getByText("Room Code"));
  fireEvent.click(screen.getByRole("button", { name: "Generate" }));
  await screen.findByText("Waiting for a player to join…");
  expect(screen.getByRole("button", { name: "Enter the arena" })).toBeDisabled();
}

async function enterHostArena() {
  await createHostRoom();
  mockState.room = {
    ...mockState.room,
    guest_user_id: "guest-user",
    guest_name: "Mira",
  };
  act(() => mockState.realtime?.({ new: mockState.room }));
  await screen.findByText("Mira joined. You're ready to start.");
  fireEvent.click(screen.getByRole("button", { name: "Enter the arena" }));
  await screen.findByRole("button", { name: "Surrender" }, { timeout: 5000 });
}

beforeEach(() => {
  mockState.room = null;
  mockState.realtime = null;
  mockState.authUserId = "host-user";
  vi.mocked(toast.error).mockClear();
});

describe("Battle Mode host lobby", () => {
  it("stores the verified Supabase user ID as the room host", async () => {
    await createHostRoom();
    expect(mockState.room.host_user_id).toBe("host-user");
  });

  it("does not mistake a different signed-in account for the room host", async () => {
    await createHostRoom();
    mockState.authUserId = "guest-user";
    fireEvent.change(screen.getByPlaceholderText("ENTER OR GENERATE CODE"), {
      target: { value: mockState.room.code },
    });
    fireEvent.click(screen.getByRole("button", { name: /Join Room/ }));

    expect(await screen.findByText("Battle starts in")).toBeInTheDocument();
    expect(mockState.room.guest_user_id).toBe("guest-user");
  });

  it("does not compare missing auth state as if it were the room host", async () => {
    await createHostRoom();
    mockState.authUserId = null;
    fireEvent.change(screen.getByPlaceholderText("ENTER OR GENERATE CODE"), {
      target: { value: mockState.room.code },
    });
    fireEvent.click(screen.getByRole("button", { name: /Join Room/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Your sign-in could not be verified. Please sign in again."),
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      "You can't join your own room — share the code with a friend.",
    );
    expect(mockState.room.guest_user_id).toBeNull();
  });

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

describe("Battle Mode surrender", () => {
  it("finishes the room and records the opponent as winner when the host surrenders", async () => {
    await enterHostArena();
    fireEvent.click(screen.getByRole("button", { name: "Surrender" }));

    expect(await screen.findByText("Mira won by surrender")).toBeInTheDocument();
    expect(screen.getByText("Match ended by surrender")).toBeInTheDocument();
    await waitFor(() => expect(mockState.room.status).toBe("finished"));
    expect(mockState.room.winner_id).toBe("guest-user");
  });

  it("shows the opponent's surrender result from a Realtime update", async () => {
    await enterHostArena();
    mockState.room = {
      ...mockState.room,
      status: "finished",
      winner_id: "host-user",
      host_progress: 42,
      guest_progress: 37,
    };
    act(() => mockState.realtime?.({ new: mockState.room }));

    expect(await screen.findByText("You won by surrender")).toBeInTheDocument();
    expect(screen.getByText("Match ended by surrender")).toBeInTheDocument();
  });

  it("shows the opponent's surrender result from the polling fallback", async () => {
    await enterHostArena();
    mockState.room = {
      ...mockState.room,
      status: "finished",
      winner_id: undefined,
      host_progress: 42,
      guest_progress: 37,
    };

    expect(
      await screen.findByText("You won by surrender", undefined, { timeout: 3500 }),
    ).toBeInTheDocument();
  });
});
