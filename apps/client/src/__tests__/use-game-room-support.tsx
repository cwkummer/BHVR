/**
 * Shared set-up for the `useGameRoom` tests (`use-game-room*.test.tsx`): a fake WebSocket, captured timers that the
 * tests run by hand, a small DOM (happy-dom), message builders and `mount`, which renders the hook in a probe.
 */
import { afterAll, afterEach, beforeAll, beforeEach } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BattleState, SelfState, ServerMessage, Trip } from "shared/protocol";
import { useGameRoom } from "../hooks/useGameRoom";

export class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  message(msg: ServerMessage | "pong") {
    this.onmessage?.({ data: msg === "pong" ? msg : JSON.stringify(msg) });
  }
  serverClose(code: number) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }
}

export type Timer = { fn: () => void; ms: number; id: number; live: boolean };
export const timers: Timer[] = [];
const real = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
};
const saved: Record<string, unknown> = {};
const GLOBALS = ["window", "document", "WebSocket", "IS_REACT_ACT_ENVIRONMENT"];

/** Installs the fake browser, WebSocket and timers for one test file. Call once, at the top of the file. */
export function installRoomEnv(): void {
  beforeAll(() => {
    const win = new Window({ url: "https://game.test/" });
    for (const k of GLOBALS) saved[k] = (globalThis as Record<string, unknown>)[k];
    Object.assign(globalThis, {
      window: win,
      document: win.document,
      WebSocket: FakeWebSocket,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
  });
  afterAll(() => {
    for (const k of GLOBALS) {
      if (saved[k] === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = saved[k];
    }
  });

  beforeEach(() => {
    FakeWebSocket.instances = [];
    timers.length = 0;
    let next = 1;
    const add = (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ fn, ms, id, live: true });
      return id as unknown as ReturnType<typeof setTimeout>;
    };
    const cancel = (id: unknown) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.live = false;
    };
    Object.assign(globalThis, { setTimeout: add, setInterval: add, clearTimeout: cancel, clearInterval: cancel });
  });
  afterEach(() => Object.assign(globalThis, real));
}

export const selfState = (over: Partial<SelfState> = {}): SelfState => ({
  username: "Me",
  buildingId: 4,
  trip: null,
  hpHalf: 30,
  maxHpHalf: 38,
  weaponBonus: 0,
  armorBonus: 0,
  inventory: {},
  nitroUntil: null,
  ...over,
});

export const trip = (playerId: string, over: Partial<Trip> = {}): Trip => ({
  playerId,
  username: playerId.toUpperCase(),
  from: 1,
  to: 2,
  departedAt: 1_000,
  arrivesAt: 6_000,
  ...over,
});

export const battleState = (over: Partial<BattleState> = {}): BattleState => ({
  id: "b1",
  buildingId: 3,
  player1Id: "me",
  player2Id: "bob",
  fighters: [] as never,
  rounds: [],
  round: 1,
  roundStartedAt: 1000,
  roundEndsAt: 3750,
  roundMs: 2750,
  status: "ACTIVE",
  myAction: null,
  uses: [],
  ...over,
});

export const syncMsg = (over: Record<string, unknown> = {}): ServerMessage =>
  ({
    type: "SYNC_STATE",
    selfId: "me",
    serverNow: Date.now() + 5000,
    self: selfState(),
    trips: [trip("bob")],
    battle: null,
    match: { playersAlive: 2, playersTotal: 2, endsAt: 99, buildingCount: 8 },
    ...over,
  }) as unknown as ServerMessage;

export type Hook = ReturnType<typeof useGameRoom>;
export type Setup = { hook: () => Hook; root: Root; shard: { calls: number }; ws: () => FakeWebSocket };

export async function mount(
  opts: { ticket?: string | null; fetch?: (room: string) => Promise<string> } = {},
): Promise<Setup> {
  let current!: Hook;
  const shard = { calls: 0 };
  const fetchTicket = opts.fetch ?? (async () => "fresh");
  const ticket = opts.ticket === undefined ? "t1" : opts.ticket;
  function Probe() {
    current = useGameRoom("na-room", ticket, fetchTicket, () => void shard.calls++);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  return { hook: () => current, root, shard, ws: () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1] };
}
export const run = (fn: () => void) => act(async () => fn());
export const unmount = (s: Setup) => act(async () => s.root.unmount());
