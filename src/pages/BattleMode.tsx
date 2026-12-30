import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Swords,
  Bot,
  Users,
  Trophy,
  Flame,
  Zap,
  Copy,
  Check,
  ArrowLeft,
  Sparkles,
  Crown,
  Skull,
} from "lucide-react";
import { toast } from "sonner";

type Duration = 15 | 25 | 45;
type Mode = "bot" | "room";
type Phase = "lobby" | "countdown" | "arena" | "waiting" | "result";
type Outcome = "win" | "loss" | "tie";

const BOT_NAMES = ["Anish", "Mira", "Kenji", "Zara", "Leo", "Nova", "Rhea", "Kai"];

export default function BattleMode() {
  const { user, isPro, loading } = useAuth();

  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (!isPro) return <Navigate to="/pricing" replace />;

  return <BattleInner />;
}

function BattleInner() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>("lobby");
  const [duration, setDuration] = useState<Duration>(25);
  const [mode, setMode] = useState<Mode>("bot");
  const [roomCode, setRoomCode] = useState("");
  const [opponent, setOpponent] = useState<string>("Focus Bot");
  const [roomId, setRoomId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [joinedGuestName, setJoinedGuestName] = useState<string | null>(null);
  const [surrenderWinner, setSurrenderWinner] = useState<string | null>(null);

  // Arena
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [opponentProgress, setOpponentProgress] = useState(0); // 0..1
  const [trash, setTrash] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [xp, setXp] = useState(0);
  const [countdown, setCountdown] = useState(3);
  const quitRef = useRef(false);
  const surrenderedRef = useRef(false);
  const opponentIdRef = useRef<string | null>(null);
  const lastPushRef = useRef(0);

  // Keep latest values available to intervals without re-subscribing
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const userIdRef = useRef(user?.id ?? null);
  userIdRef.current = user?.id ?? null;
  const secondsLeftRef = useRef(secondsLeft);
  secondsLeftRef.current = secondsLeft;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const showSurrenderResult = (result: "win" | "loss", winnerName: string) => {
    quitRef.current = true;
    setOutcome(result);
    setXp(0);
    setSecondsLeft(0);
    setTrash(null);
    setSurrenderWinner(winnerName);
    setPhase("result");
  };

  // Live sync of the current battle_rooms row (realtime + polling fallback)
  useEffect(() => {
    if (!roomId) return;
    let cancelled = false;

    const applyRow = (row: any, source: string) => {
      if (!row || cancelled) return;
      // Determine role from the row itself: compare current user id to host_user_id.
      // Never trust local state alone — a stale isHost flag leaves opponent at 0.
      const myId = userIdRef.current;
      const amHost = row.host_user_id ? row.host_user_id === myId : isHostRef.current;
      if (row.host_user_id && amHost !== isHostRef.current) {
        isHostRef.current = amHost;
        setIsHost(amHost);
      }
      opponentIdRef.current = (amHost ? row.guest_user_id : row.host_user_id) || null;
      // DB stores integer percentages 0..100 -> convert to 0..1
      const raw = Number(amHost ? row.guest_progress : row.host_progress) || 0;
      const next = Math.min(1, Math.max(0, raw / 100));
      console.log(`[Battle][${source}] row:`, row, "amHost:", amHost, "-> opponentProgress:", next);
      if (amHost) {
        const guestName = row.guest_user_id
          ? row.guest_name || "Your opponent"
          : null;
        setJoinedGuestName(guestName);
        setOpponent(guestName || "Waiting for opponent…");
      } else {
        if (row.host_name) setOpponent(row.host_name);
      }
      setOpponentProgress((prev) => {
        if (prev !== next) console.log(`[Battle][${source}] state update ${prev} -> ${next}`);
        return next;
      });

      const battleIsActive =
        phaseRef.current === "arena" ||
        phaseRef.current === "waiting" ||
        phaseRef.current === "countdown";
      if (row.status === "finished" && battleIsActive) {
        const winnerId = typeof row.winner_id === "string" ? row.winner_id : "";
        const bothFinished = Number(row.host_progress) >= 100 && Number(row.guest_progress) >= 100;
        // A finished room with an incomplete timer is a surrender. The winner_id
        // is used when available; polling can still infer it from the local role.
        if (winnerId || !bothFinished) {
          const iWon = winnerId ? winnerId === myId : !surrenderedRef.current;
          const opponentName = amHost ? row.guest_name : row.host_name;
          showSurrenderResult(
            iWon ? "win" : "loss",
            iWon ? "You" : opponentName || "Your opponent",
          );
          return;
        }
      }
    };

    const fetchRow = async () => {
      const { data, error } = await (supabase as any)
        .from("battle_rooms")
        .select("id, host_user_id, guest_user_id, host_name, guest_name, host_progress, guest_progress, status")
        .eq("id", roomId)
        .maybeSingle();
      if (error) console.error("[Battle][poll] fetch failed:", error.message);
      else console.log("[Battle][poll] fetched row:", data);
      applyRow(data, "poll");
    };

    // Seed immediately so the opponent isn't stuck at 0 before the first event
    fetchRow();

    let channel: ReturnType<typeof supabase.channel> | null = null;
    let retryTimer: number | undefined;
    let attempt = 0;

    const subscribe = () => {
      if (cancelled) return;
      if (channel) { supabase.removeChannel(channel); channel = null; }
      channel = supabase
        .channel(`battle_room:${roomId}:${Date.now()}`)
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "battle_rooms", filter: `id=eq.${roomId}` },
          (payload) => {
            console.log("[Battle][realtime] payload.new:", payload.new);
            applyRow(payload.new, "realtime");
          }
        )
        .subscribe((status) => {
          console.log("[Battle][realtime] channel status:", status, "room:", roomId);
          if (status === "SUBSCRIBED") attempt = 0;
          if ((status === "CHANNEL_ERROR" || status === "TIMED_OUT") && !cancelled) {
            const delay = Math.min(15000, 1000 * 2 ** attempt++);
            console.warn(`[Battle][realtime] ${status} — reconnecting in ${delay}ms`);
            window.clearTimeout(retryTimer);
            retryTimer = window.setTimeout(subscribe, delay);
          }
        });
    };
    subscribe();

    // Fallback poll keeps running regardless of realtime state
    const poll = setInterval(fetchRow, 2000);

    return () => {
      cancelled = true;
      clearInterval(poll);
      window.clearTimeout(retryTimer);
      if (channel) supabase.removeChannel(channel);
    };
  }, [roomId]);

  // Push my progress upstream while in the arena (room mode only)
  useEffect(() => {
    if (phase !== "arena" || !roomId) return;
    const totalSecs = duration * 60;

    const push = async () => {
      const myProgress = totalSecs
        ? Math.min(1, Math.max(0, 1 - secondsLeftRef.current / totalSecs))
        : 0;
      // Supabase expects INTEGER percentages (0..100), not floats like 0.0053.
      const progressPct = Math.round(Math.min(100, Math.max(0, (myProgress * 100) || 0)));
      const patch = isHostRef.current
        ? { host_progress: progressPct, updated_at: new Date().toISOString() }
        : { guest_progress: progressPct, updated_at: new Date().toISOString() };
      const { data, error } = await (supabase as any)
        .from("battle_rooms")
        .update(patch)
        .eq("id", roomId)
        .select("id, host_progress, guest_progress");
      if (error) {
        console.error("[Battle][push] failed:", error.message, patch);
      } else if (!data || data.length === 0) {
        console.warn("[Battle][push] update matched 0 rows (RLS or wrong room id):", roomId, patch);
        // Fallback: plain write without .select() — some RLS setups allow the
        // UPDATE but block the implicit SELECT of returned rows.
        const { error: fbErr } = await (supabase as any)
          .from("battle_rooms")
          .update(patch)
          .eq("id", roomId);
        if (fbErr) console.error("[Battle][push] fallback write failed:", fbErr.message, patch);
        else console.log("[Battle][push] fallback write sent:", patch);
      } else {
        console.log("[Battle][push] wrote:", patch, "-> row now:", data[0]);
      }
    };


    push();
    const id = setInterval(push, 1000);
    return () => clearInterval(id);
  }, [phase, roomId, duration]);


  const total = duration * 60;
  const userProgress = total ? 1 - secondsLeft / total : 0;

  // Countdown 3-2-1
  useEffect(() => {
    if (phase !== "countdown") return;
    setCountdown(3);
    let n = 3;
    const id = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(id);
        setSecondsLeft(total);
        setOpponentProgress(0);
        quitRef.current = false;
        setPhase("arena");
      } else {
        setCountdown(n);
      }
    }, 900);
    return () => clearInterval(id);
  }, [phase, total]);

  // Arena tick — user timer + opponent progress + battle text
  useEffect(() => {
    if (phase !== "arena") return;
    const start = Date.now();
    // Opponent's secret pace: slightly variable around a finish slightly slower/faster than user
    const opponentTotalMs = total * 1000 * (0.92 + Math.random() * 0.2);
    let lastTrash = 0;

    const id = setInterval(() => {
      const elapsed = Date.now() - start;
      const left = Math.max(0, total - Math.floor(elapsed / 1000));
      setSecondsLeft(left);
      if (mode !== "room") {
        const op = Math.min(1, elapsed / opponentTotalMs);
        setOpponentProgress(op);
        if (op >= 1) {
          clearInterval(id);
          finish("loss");
          return;
        }
      }

      // Trash talk every ~12s
      if (Date.now() - lastTrash > 12000 && left > 4) {
        lastTrash = Date.now();
        const lines = [
          `${opponent} is gaining momentum!`,
          `${opponent} just hit a deep focus streak.`,
          "Don't break — they're catching up!",
          `${opponent} looks rattled. Push harder!`,
          "You're in the zone. Keep going.",
          `${opponent} took a micro-break. Capitalize!`,
        ];
        setTrash(lines[Math.floor(Math.random() * lines.length)]);
        setTimeout(() => setTrash(null), 3500);
      }

      // Win by finishing the timer
      if (left <= 0) {
        clearInterval(id);
        if (mode === "room") void reportFinalAndWait();
        else finish("win");
      }
    }, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Room mode: write my final score (100) and wait for the opponent's.
  const reportFinalAndWait = async () => {
    if (quitRef.current || !roomId) return;
    setSecondsLeft(0);
    setPhase("waiting");
    const patch = isHostRef.current ? { host_progress: 100 } : { guest_progress: 100 };
    for (let i = 0; i < 3; i++) {
      const { error } = await (supabase as any).from("battle_rooms").update(patch).eq("id", roomId);
      if (!error) { console.log("[Battle][final] reported", patch); return; }
      console.error("[Battle][final] report failed, retrying:", error.message);
      await new Promise((res) => setTimeout(res, 1000));
    }
    toast.error("Couldn't report your final score — still retrying via sync.");
  };

  // Room mode: show results only once BOTH scores are confirmed in the DB.
  useEffect(() => {
    if (phase !== "waiting" || mode !== "room") return;
    if (opponentProgress >= 1) {
      (supabase as any).from("battle_rooms").update({ status: "finished" }).eq("id", roomId);
      finish("tie");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opponentProgress, phase, mode]);


  const finish = async (result: Outcome) => {
    if (quitRef.current) return;
    setSurrenderWinner(null);
    setOutcome(result);
    setPhase("result");
    const earned = result === "win" ? duration * 10 : Math.floor(duration * 3);
    setXp(earned);

    // Log a study session when the full duel was completed (win or both finished)
    if ((result === "win" || result === "tie") && user) {
      const { error } = await supabase.from("study_sessions").insert({
        user_id: user.id,
        duration_minutes: duration,
        completed_at: new Date().toISOString(),
      });
      if (error) toast.error("Couldn't save session: " + error.message);
      else toast.success(`${result === "tie" ? "Duel complete!" : "Victory!"} +${duration}m logged to leaderboard.`);

      // Increment the user's focus-time totals on their profile.
      try {
        const { data: prof, error: profErr } = await supabase
          .from("profiles")
          .select("total_focus_time, weekly_focus_time")
          .eq("id", user.id)
          .maybeSingle();
        if (profErr) {
          console.warn("[Battle] profiles fetch failed:", profErr.message);
        } else {
          const p = (prof ?? {}) as { total_focus_time?: number; weekly_focus_time?: number };
          const { error: updErr } = await supabase
            .from("profiles")
            .update({
              total_focus_time: (p.total_focus_time ?? 0) + duration,
              weekly_focus_time: (p.weekly_focus_time ?? 0) + duration,
            } as any)
            .eq("id", user.id);
          if (updErr) console.warn("[Battle] profiles update failed:", updErr.message);
        }
      } catch (e) {
        console.warn("[Battle] focus-time update threw:", e);
      }
    }
  };

  const startBattle = () => {
    if (mode === "bot") {
      setOpponent(BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)]);
      setRoomId(null);
      setIsHost(false);
    } else if (!roomId) {
      toast.error("Generate or join a room first");
      return;
    } else if (isHost && !joinedGuestName) {
      toast.error("Waiting for a player to join your room");
      return;
    }
    surrenderedRef.current = false;
    setSurrenderWinner(null);
    setPhase("countdown");
  };

  const generateRoomCode = async () => {
    const {
      data: { user: authUser },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !authUser?.id) {
      toast.error("Your sign-in could not be verified. Please sign in again.");
      return;
    }
    const code = Math.random().toString(36).slice(2, 8).toUpperCase();
    const hostName =
      (authUser.user_metadata?.display_name as string) ||
      (authUser.email?.split("@")[0] ?? "Host");
    const { data, error } = await (supabase as any)
      .from("battle_rooms")
      .insert({
        code,
        host_user_id: authUser.id,
        host_name: hostName,
        duration_minutes: duration,
      })
      .select("id")
      .single();
    if (error || !data) {
      toast.error("Couldn't create room: " + (error?.message ?? "unknown"));
      return;
    }
    setRoomCode(code);
    setRoomId(data.id);
    setIsHost(true);
    setJoinedGuestName(null);
    setOpponent("Waiting for opponent…");
    toast.success(`Room ${code} created — share to invite.`);
  };

  const copyCode = () => {
    if (!roomCode) return;
    navigator.clipboard.writeText(roomCode);
    toast.success("Room code copied");
  };

  const surrender = async () => {
    if (mode === "room" && roomId) {
      if (surrenderedRef.current) return;
      surrenderedRef.current = true;
      quitRef.current = true;
      const winnerName = opponent || "Your opponent";
      showSurrenderResult("loss", winnerName);

      let winnerId = opponentIdRef.current;
      if (!winnerId) {
        const { data: room } = await (supabase as any)
          .from("battle_rooms")
          .select("host_user_id, guest_user_id")
          .eq("id", roomId)
          .maybeSingle();
        winnerId = (isHostRef.current ? room?.guest_user_id : room?.host_user_id) || null;
        opponentIdRef.current = winnerId;
      }

      const statusPatch = { status: "finished", updated_at: new Date().toISOString() };
      const patch = winnerId ? { ...statusPatch, winner_id: winnerId } : statusPatch;
      let { error: surrenderError } = await (supabase as any)
        .from("battle_rooms")
        .update(patch)
        .eq("id", roomId);

      // Older room tables may not have winner_id. Still end the match rather
      // than leaving the opponent trapped in the arena.
      if (surrenderError && winnerId) {
        console.warn("[Battle][surrender] winner_id unavailable; ending without it:", surrenderError.message);
        const fallback = await (supabase as any)
          .from("battle_rooms")
          .update(statusPatch)
          .eq("id", roomId);
        surrenderError = fallback.error;
      }
      if (surrenderError) {
        console.error("[Battle][surrender] failed:", surrenderError.message);
        toast.error("Match ended locally, but couldn't notify your opponent. Please try again.");
      }
      return;
    }

    quitRef.current = true;
    setOutcome(null);
    setSecondsLeft(0);
    setOpponentProgress(0);
    setTrash(null);
    setOpponent("Focus Bot");
    setRoomId(null);
    setIsHost(false);
    setPhase("lobby");
    toast("Match abandoned");
    navigate("/battle", { replace: true });
  };

  const joinRoom = async () => {
    const {
      data: { user: authUser },
      error: authError,
    } = await supabase.auth.getUser();
    const currentUserId = typeof authUser?.id === "string" ? authUser.id.trim() : "";
    if (authError || !currentUserId) {
      toast.error("Your sign-in could not be verified. Please sign in again.");
      return;
    }
    const code = roomCode.trim().toUpperCase();
    if (code.length < 4) {
      toast.error("Enter a valid room code");
      return;
    }
    const { data, error } = await (supabase as any)
      .from("battle_rooms")
      .select("id, host_name, host_user_id, duration_minutes")
      .eq("code", code)
      .maybeSingle();
    if (error || !data) {
      toast.error("Room not found. Check the code and try again.");
      return;
    }
    const roomHostId = typeof data.host_user_id === "string" ? data.host_user_id.trim() : "";
    if (!roomHostId) {
      toast.error("Couldn't verify who created this room. Please try again.");
      return;
    }
    if (roomHostId === currentUserId) {
      toast.error("You can't join your own room — share the code with a friend.");
      return;
    }
    const guestName =
      (authUser?.user_metadata?.display_name as string) ||
      (authUser?.email?.split("@")[0] ?? "Guest");
    const { error: updErr } = await (supabase as any)
      .from("battle_rooms")
      .update({
        guest_user_id: currentUserId,
        guest_name: guestName,
        guest_progress: 0,
        status: "active",
      })
      .eq("id", data.id);
    if (updErr) {
      toast.error("Couldn't join room: " + updErr.message);
      return;
    }
    if (data.duration_minutes && [15, 25, 45].includes(data.duration_minutes)) {
      setDuration(data.duration_minutes as Duration);
    }
    // Immediate initial fetch so opponent progress seeds from the database
    // instead of defaulting to 0 while waiting for the first realtime event.
    const { data: seed } = await (supabase as any)
      .from("battle_rooms")
      .select("id, host_user_id, guest_user_id, host_name, guest_name, host_progress, guest_progress, status")
      .eq("id", data.id)
      .maybeSingle();
    if (seed) {
      console.log("[Battle][join] initial row:", seed);
      setOpponentProgress(Math.min(1, (Number(seed.host_progress) || 0) / 100));
    }
    setRoomId(data.id);
    setIsHost(false);
    setJoinedGuestName(null);
    surrenderedRef.current = false;
    setSurrenderWinner(null);
    setOpponent(data.host_name || `Player ${code.slice(-3)}`);
    toast.success(`Joined ${data.host_name}'s room!`);
    setPhase("countdown");
  };

  const resetToLobby = () => {
    quitRef.current = true;
    surrenderedRef.current = false;
    setSurrenderWinner(null);
    setOutcome(null);
    setSecondsLeft(0);
    setOpponentProgress(0);
    setPhase("lobby");
  };

  // ---------- RENDER ----------

  if (phase === "lobby") {
    return (
      <Lobby
        duration={duration}
        setDuration={setDuration}
        mode={mode}
        setMode={setMode}
        roomCode={roomCode}
        setRoomCode={setRoomCode}
        isHost={isHost}
        joinedGuestName={joinedGuestName}
        generateRoomCode={generateRoomCode}
        copyCode={copyCode}
        joinRoom={joinRoom}
        onStart={startBattle}
      />
    );
  }

  if (phase === "countdown") {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center">
        <div className="text-sm uppercase tracking-[0.3em] text-muted-foreground mb-6">
          Battle starts in
        </div>
        <div
          key={countdown}
          className="text-[160px] leading-none font-black text-gradient animate-scale-in"
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          {countdown}
        </div>
        <div className="mt-8 text-muted-foreground">vs {opponent}</div>
      </div>
    );
  }

  if (phase === "arena") {
    return (
      <Arena
        opponent={opponent}
        secondsLeft={secondsLeft}
        userProgress={userProgress}
        opponentProgress={opponentProgress}
        trash={trash}
        onSurrender={surrender}
      />
    );
  }

  if (phase === "waiting") {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center gap-4">
        <div className="w-12 h-12 rounded-full border-4 border-primary/30 border-t-primary animate-spin" />
        <h2 className="text-2xl font-bold">Your timer is done!</h2>
        <p className="text-muted-foreground">
          Waiting for {opponent} to finish… ({Math.round(opponentProgress * 100)}%)
        </p>
        <Button variant="secondary" onClick={surrender}>Leave match</Button>
      </div>
    );
  }

  // Result
  return (
    <ResultScreen
      outcome={outcome!}
      xp={xp}
      duration={duration}
      surrenderWinner={surrenderWinner}
      opponent={opponent}
      onPlayAgain={resetToLobby}
      onLeaderboard={() => navigate("/leaderboard")}
    />
  );
}

// ---------------- LOBBY ----------------

function Lobby({
  duration,
  setDuration,
  mode,
  setMode,
  roomCode,
  setRoomCode,
  isHost,
  joinedGuestName,
  generateRoomCode,
  copyCode,
  joinRoom,
  onStart,
}: {
  duration: Duration;
  setDuration: (d: Duration) => void;
  mode: Mode;
  setMode: (m: Mode) => void;
  roomCode: string;
  setRoomCode: (v: string) => void;
  isHost: boolean;
  joinedGuestName: string | null;
  generateRoomCode: () => void;
  copyCode: () => void;
  joinRoom: () => void;
  onStart: () => void;
}) {
  return (
    <div className="space-y-8 max-w-4xl mx-auto">
      <div className="text-center space-y-2">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-accent/10 border border-accent/30 text-accent text-xs uppercase tracking-wider">
          <Swords className="w-3 h-3" /> Focus Duel
        </div>
        <h1 className="text-4xl font-bold">Choose your battle</h1>
        <p className="text-muted-foreground">
          Lock in a duration, pick your opponent, and out-focus them.
        </p>
      </div>

      {/* Duration */}
      <Card className="p-6 bg-gradient-card border-border">
        <div className="text-xs uppercase tracking-wider text-muted-foreground mb-4">
          Battle duration
        </div>
        <div className="grid grid-cols-3 gap-3">
          {([15, 25, 45] as Duration[]).map((d) => {
            const active = duration === d;
            return (
              <button
                key={d}
                onClick={() => setDuration(d)}
                className={`relative rounded-2xl p-5 text-left transition-all border ${
                  active
                    ? "border-primary bg-primary/10 shadow-glow"
                    : "border-border bg-secondary/40 hover:border-primary/40"
                }`}
              >
                <div className="text-3xl font-bold tabular-nums">{d}m</div>
                <div className="text-xs text-muted-foreground mt-1">
                  {d === 15 ? "Sprint" : d === 25 ? "Standard" : "Marathon"}
                </div>
                {active && (
                  <div className="absolute top-3 right-3 w-2 h-2 rounded-full bg-primary shadow-glow" />
                )}
              </button>
            );
          })}
        </div>
      </Card>

      {/* Opponent */}
      <div className="grid md:grid-cols-2 gap-4">
        <Card
          onClick={() => setMode("bot")}
          className={`p-6 cursor-pointer transition-all border ${
            mode === "bot"
              ? "border-primary bg-primary/5 shadow-glow"
              : "border-border bg-gradient-card hover:border-primary/40"
          }`}
        >
          <div className="flex items-start justify-between mb-3">
            <div className="w-12 h-12 rounded-xl gradient-primary flex items-center justify-center shadow-glow">
              <Bot className="w-6 h-6 text-primary-foreground" />
            </div>
            {mode === "bot" && (
              <Check className="w-5 h-5 text-primary" />
            )}
          </div>
          <h3 className="text-lg font-semibold mb-1">Focus Bot</h3>
          <p className="text-sm text-muted-foreground">
            Instant matchup against an AI rival with adaptive pacing.
          </p>
        </Card>

        <Card
          onClick={() => setMode("room")}
          className={`p-6 cursor-pointer transition-all border ${
            mode === "room"
              ? "border-accent bg-accent/5"
              : "border-border bg-gradient-card hover:border-accent/40"
          }`}
        >
          <div className="flex items-start justify-between mb-3">
            <div className="w-12 h-12 rounded-xl gradient-accent flex items-center justify-center">
              <Users className="w-6 h-6 text-accent-foreground" />
            </div>
            {mode === "room" && <Check className="w-5 h-5 text-accent" />}
          </div>
          <h3 className="text-lg font-semibold mb-1">Room Code</h3>
          <p className="text-sm text-muted-foreground">
            Create a private room and challenge a friend.
          </p>

          {mode === "room" && (
            <div className="mt-4 space-y-3" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-2">
                <Input
                  value={roomCode}
                  onChange={(e) => setRoomCode(e.target.value.toUpperCase().slice(0, 6))}
                  placeholder="ENTER OR GENERATE CODE"
                  className="font-mono tracking-[0.3em] uppercase text-center"
                />
                <Button variant="secondary" size="icon" onClick={copyCode} disabled={!roomCode}>
                  <Copy className="w-4 h-4" />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={generateRoomCode}>
                  Generate
                </Button>
                <Button variant="default" onClick={joinRoom} disabled={roomCode.length < 4}>
                  <Users className="w-4 h-4 mr-1" /> Join Room
                </Button>
              </div>
              <p aria-live="polite" className="text-[10px] text-muted-foreground text-center">
                {isHost
                  ? joinedGuestName
                    ? `${joinedGuestName} joined. You're ready to start.`
                    : "Waiting for a player to join…"
                  : "Paste a friend's code and hit Join, or Generate one to share."}
              </p>
            </div>
          )}
        </Card>
      </div>

      <Button
        size="lg"
        className="w-full h-14 text-base shadow-glow"
        onClick={onStart}
        disabled={mode === "room" && isHost && !joinedGuestName}
      >
        <Swords className="w-5 h-5 mr-2" />
        Enter the arena
      </Button>
    </div>
  );
}

// ---------------- ARENA ----------------

function Arena({
  opponent,
  secondsLeft,
  userProgress,
  opponentProgress,
  trash,
  onSurrender,
}: {
  opponent: string;
  secondsLeft: number;
  userProgress: number;
  opponentProgress: number;
  trash: string | null;
  onSurrender: () => void;
}) {
  const { user } = useAuth();
  const userName =
    (user?.user_metadata?.display_name as string) ||
    (user?.email?.split("@")[0] ?? "You");

  const mm = Math.floor(secondsLeft / 60).toString().padStart(2, "0");
  const ss = (secondsLeft % 60).toString().padStart(2, "0");

  const leading =
    userProgress > opponentProgress ? "user" : userProgress < opponentProgress ? "opp" : "tie";

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Top bar */}
      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={onSurrender}>
          <ArrowLeft className="w-4 h-4 mr-1" /> Surrender
        </Button>
        <div className="text-xs uppercase tracking-[0.3em] text-muted-foreground">
          Focus Duel · Live
        </div>
        <div className="w-24" />
      </div>

      {/* Trash talk overlay */}
      <div className="h-6 flex items-center justify-center">
        {trash && (
          <div className="px-4 py-1 rounded-full bg-accent/15 border border-accent/40 text-accent text-xs animate-fade-in flex items-center gap-2">
            <Flame className="w-3 h-3" />
            {trash}
          </div>
        )}
      </div>

      {/* Split arena */}
      <div className="grid md:grid-cols-[1fr_auto_1fr] gap-4 items-stretch">
        <Fighter
          name={userName}
          accent="primary"
          progress={userProgress}
          isLeading={leading === "user"}
          big={
            <div className="font-black tabular-nums text-7xl md:text-8xl text-gradient leading-none">
              {mm}:{ss}
            </div>
          }
          subtitle="Your focus timer"
          icon={<Zap className="w-5 h-5" />}
        />

        <div className="flex md:flex-col items-center justify-center gap-2 px-2">
          <div className="text-[10px] uppercase tracking-[0.3em] text-muted-foreground">vs</div>
          <div className="w-10 h-10 rounded-full bg-secondary border border-border flex items-center justify-center">
            <Swords className="w-5 h-5 text-accent" />
          </div>
        </div>

        <Fighter
          name={opponent}
          accent="accent"
          progress={opponentProgress}
          isLeading={leading === "opp"}
          big={
            <div className="font-black tabular-nums text-7xl md:text-8xl leading-none text-accent">
              {Math.round(opponentProgress * 100)}%
            </div>
          }
          subtitle="Opponent progress"
          icon={<Bot className="w-5 h-5" />}
        />
      </div>
    </div>
  );
}

function Fighter({
  name,
  accent,
  progress,
  isLeading,
  big,
  subtitle,
  icon,
}: {
  name: string;
  accent: "primary" | "accent";
  progress: number;
  isLeading: boolean;
  big: React.ReactNode;
  subtitle: string;
  icon: React.ReactNode;
}) {
  const ring = accent === "primary" ? "ring-primary/40" : "ring-accent/40";
  const grad = accent === "primary" ? "gradient-primary" : "gradient-accent";
  return (
    <Card
      className={`relative p-6 bg-gradient-card border-border overflow-hidden ${
        isLeading ? `ring-2 ${ring} shadow-glow` : ""
      }`}
    >
      <div className="absolute inset-0 opacity-30 pointer-events-none" style={{ background: "var(--gradient-hero)" }} />
      <div className="relative flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className={`w-10 h-10 rounded-xl ${grad} flex items-center justify-center shadow-glow`}>
            <span className="text-primary-foreground">{icon}</span>
          </div>
          <div>
            <div className="font-semibold">{name}</div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              {subtitle}
            </div>
          </div>
        </div>
        {isLeading && (
          <div className="flex items-center gap-1 px-2 py-1 rounded-full bg-warning/15 text-warning text-[10px] uppercase tracking-wider">
            <Crown className="w-3 h-3" /> Leading
          </div>
        )}
      </div>

      <div className="relative flex items-center justify-center py-8 min-h-[180px]">
        {big}
      </div>

      <div className="relative">
        <div className="h-2.5 rounded-full bg-secondary overflow-hidden">
          <div
            className={`h-full ${grad} shadow-glow transition-all duration-300`}
            style={{ width: `${Math.min(100, progress * 100)}%` }}
          />
        </div>
        <div className="mt-2 flex justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
          <span>Progress</span>
          <span className="tabular-nums">{Math.round(progress * 100)}%</span>
        </div>
      </div>
    </Card>
  );
}

// ---------------- RESULT ----------------

function ResultScreen({
  outcome,
  xp,
  duration,
  surrenderWinner,
  opponent,
  onPlayAgain,
  onLeaderboard,
}: {
  outcome: Outcome;
  xp: number;
  duration: number;
  surrenderWinner: string | null;
  opponent: string;
  onPlayAgain: () => void;
  onLeaderboard: () => void;
}) {
  const win = outcome === "win" || outcome === "tie";
  const tie = outcome === "tie";
  const surrendered = Boolean(surrenderWinner);
  return (
    <div className="max-w-xl mx-auto">
      <Card className="relative p-10 text-center bg-gradient-card border-border overflow-hidden">
        <div
          className="absolute inset-0 opacity-40 pointer-events-none"
          style={{ background: "var(--gradient-hero)" }}
        />
        <div className="relative">
          <div
            className={`w-20 h-20 rounded-3xl flex items-center justify-center mx-auto mb-5 shadow-glow ${
              win ? "gradient-primary" : "bg-secondary border border-border"
            }`}
          >
            {win ? (
              <Trophy className="w-10 h-10 text-primary-foreground" />
            ) : (
              <Skull className="w-10 h-10 text-muted-foreground" />
            )}
          </div>
          <div className="text-xs uppercase tracking-[0.3em] text-muted-foreground mb-2">
            {surrendered ? "Match ended by surrender" : tie ? "Tie — both finished" : win ? "Victory" : "Defeat"}
          </div>
          <h2 className="text-4xl font-bold mb-2">
            {surrendered
              ? `${surrenderWinner} won by surrender`
              : tie
                ? `You and ${opponent} both made it`
                : win
                  ? "You out-focused them"
                  : `${opponent} took this one`}
          </h2>
          <p className="text-muted-foreground mb-8">
            {surrendered
              ? "The match ended early by surrender. No focus minutes were logged."
              : win
                ? `+${duration} minutes added to your weekly leaderboard total.`
                : "Shake it off — your next round is one click away."}
          </p>

          <div className="grid grid-cols-2 gap-3 mb-8">
            <div className="rounded-xl bg-secondary/50 p-4">
              <div className="text-3xl font-bold tabular-nums flex items-center justify-center gap-2">
                <Sparkles className="w-5 h-5 text-primary" />
                {xp}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-1">
                XP earned
              </div>
            </div>
            <div className="rounded-xl bg-secondary/50 p-4">
              <div className="text-3xl font-bold tabular-nums">
                {surrendered ? 0 : win ? duration : 0}m
              </div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mt-1">
                Logged to leaderboard
              </div>
            </div>
          </div>

          <div className="flex items-center justify-center gap-2 flex-wrap">
            <Button variant="secondary" onClick={onLeaderboard}>
              <Trophy className="w-4 h-4 mr-1" /> Leaderboard
            </Button>
            <Button onClick={onPlayAgain}>
              <Swords className="w-4 h-4 mr-1" /> Battle again
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
