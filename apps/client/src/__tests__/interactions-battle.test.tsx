/**
 * Interaction tests (happy-dom, React `act`) for the duel window: its countdown and its action buttons.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { BattleState } from "shared/protocol";
import { BattleModal } from "../components/BattleModal";
import type { DuelOver } from "../hooks/useGameRoom";
import { button, click, frames, installDom, mount, roots } from "./dom-support";

installDom();

describe("BattleModal countdown", () => {
  const realNow = Date.now;
  afterEach(() => {
    Date.now = realNow;
  });

  const fighters = [
    {
      id: "me",
      username: "Me",
      attack: 5,
      defense: 4,
      stamina: 3,
      maxHpHalf: 20,
      startHpHalf: 20,
      drHalf: 0,
    },
    {
      id: "bob",
      username: "Bob",
      attack: 5,
      defense: 4,
      stamina: 3,
      maxHpHalf: 20,
      startHpHalf: 20,
      drHalf: 0,
    },
  ];
  const battle = (t0: number, over: Partial<BattleState> = {}): BattleState => ({
    id: "b1",
    buildingId: 3,
    player1Id: "me",
    player2Id: "bob",
    fighters: fighters as never,
    rounds: [],
    round: 1,
    roundStartedAt: t0,
    roundEndsAt: t0 + 2750,
    roundMs: 2750,
    status: "ACTIVE",
    myAction: null,
    uses: [],
    ...over,
  });

  test("the bar drains frame by frame and the buttons lock when it reaches zero", async () => {
    let t = 1_000_000;
    Date.now = () => t;
    {
      const host = await mount(
        <BattleModal
          myId="me"
          where="D1"
          battle={battle(t)}
          clockOffsetMs={0}
          latencyMs={0}
          onAction={() => {}}
          inventory={{}}
          onUseItem={() => {}}
        />,
      );
      const bar = () => Number(host.querySelector('[data-testid="round-timer"]')!.getAttribute("aria-valuenow"));
      expect(bar()).toBe(100);
      expect(button(host, "Attack").disabled).toBe(false);

      t += 1375; // half the round
      await act(async () => frames.splice(0).forEach((f) => f()));
      expect(bar()).toBe(50);

      t += 2000; // past the end
      await act(async () => frames.splice(0).forEach((f) => f()));
      expect(bar()).toBe(0);
      expect(button(host, "Attack").disabled).toBe(true);
      expect(host.textContent).toContain("Locked in: you will attack this round.");
    }
  });

  test("the log scrolls to the newest round when one is added", async () => {
    const t = Date.now();
    const proto = window.HTMLElement.prototype as unknown as { scrollIntoView?: () => void };
    const savedScroll = proto.scrollIntoView;
    let scrolls = 0;
    proto.scrollIntoView = () => void scrolls++;
    try {
      const round = { round: 1, firstAttackerId: "me", actions: {}, uses: [], attacks: [], fledIds: [] };
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      roots.push(root);
      const el = (b: BattleState) => (
        <BattleModal
          myId="me"
          where="D1"
          battle={b}
          clockOffsetMs={0}
          latencyMs={0}
          onAction={() => {}}
          inventory={{}}
          onUseItem={() => {}}
        />
      );
      await act(async () => root.render(el(battle(t))));
      const first = scrolls;
      await act(async () => root.render(el(battle(t, { rounds: [round], round: 2 }))));
      expect(scrolls).toBe(first + 1);
    } finally {
      proto.scrollIntoView = savedScroll;
    }
  });
});

describe("BattleModal buttons", () => {
  test("Attack and Flee report the player's choice", async () => {
    const t = Date.now();
    const f = (id: string) => ({
      id,
      username: id,
      attack: 5,
      defense: 4,
      stamina: 3,
      maxHpHalf: 20,
      startHpHalf: 20,
      drHalf: 0,
    });
    const battle = {
      id: "b1",
      buildingId: 3,
      player1Id: "me",
      player2Id: "bob",
      fighters: [f("me"), f("bob")],
      rounds: [],
      round: 1,
      roundStartedAt: t,
      roundEndsAt: t + 2750,
      roundMs: 2750,
      status: "ACTIVE",
      myAction: null,
      uses: [],
    } as unknown as BattleState;
    const chosen: string[] = [];
    const host = await mount(
      <BattleModal
        myId="me"
        where="D1"
        battle={battle}
        clockOffsetMs={0}
        latencyMs={0}
        onAction={(a) => chosen.push(a)}
        inventory={{}}
        onUseItem={() => {}}
      />,
    );
    await click(button(host, "Flee"));
    await click(button(host, "Attack"));
    expect(chosen).toEqual(["FLEE", "ATTACK"]);
  });
});

describe("BattleModal focus", () => {
  const f = (id: string) => ({
    id,
    username: id,
    attack: 5,
    defense: 4,
    stamina: 3,
    maxHpHalf: 20,
    startHpHalf: 20,
    drHalf: 0,
  });
  const duel = () => {
    const t = Date.now();
    return {
      id: "b1",
      buildingId: 3,
      player1Id: "me",
      player2Id: "bob",
      fighters: [f("me"), f("bob")],
      rounds: [],
      round: 1,
      roundStartedAt: t,
      roundEndsAt: t + 60_000,
      roundMs: 60_000,
      status: "ACTIVE",
      myAction: null,
      uses: [],
    } as unknown as BattleState;
  };
  const el = (over: DuelOver | null) => (
    <BattleModal
      myId="me"
      where="D1"
      battle={duel()}
      clockOffsetMs={0}
      latencyMs={0}
      onAction={() => {}}
      inventory={{}}
      onUseItem={() => {}}
      over={over}
      onExit={() => {}}
    />
  );

  test("focus moves to Attack when the duel opens, and to Exit when the player has won", async () => {
    // Something behind the duel has focus, as a map button or the found popup would.
    const behind = document.createElement("button");
    document.body.appendChild(behind);
    behind.focus();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(el(null)));
    expect(document.activeElement).toBe(button(host, "Attack"));
    await act(async () => root.render(el({ loserId: "bob", opponentName: "bob", log: "", loot: [] })));
    expect(document.activeElement).toBe(button(host, "Exit"));
  });
});
