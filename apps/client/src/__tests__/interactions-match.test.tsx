/**
 * Interaction tests (happy-dom, React `act`) for the match screen: the building map and its travellers, the header
 * and the found-item popup.
 */

import { describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { buildingMapFor, buildingMapOfSize, MOVEMENT } from "shared/building-map";
import { DUEL_CONFIG } from "shared/duel-config";
import { ITEM_CONFIG } from "shared/item-config";
import type { MatchInfo, SelfState, Trip } from "shared/protocol";
import { BuildingMap } from "../components/BuildingMap";
import { FoundPopup } from "../components/FoundPopup";
import { MatchHeader, RULES_TEXT } from "../components/MatchHeader";
import { TravelDelayNotice } from "../components/TravelDelayNotice";
import { button, click, frames, installDom, mount, roots } from "./dom-support";

installDom();

describe("BuildingMap", () => {
  // 8 buildings: A1 A2 A3 / B1 B2 B3 / C1 C2. A match's map is always full; the map draws any count.
  const map = buildingMapOfSize(8);
  const noTrips: Trip[] = [];
  const props = {
    map,
    selfId: "me",
    here: 4 as number | null,
    ownTrip: null as Trip | null,
    trips: noTrips,
    clockOffsetMs: 0,
    canTravel: true,
    onTravel: (_to: number) => {},
  };
  const trip = (playerId: string, over: Partial<Trip> = {}): Trip => ({
    playerId,
    username: playerId.toUpperCase(),
    from: 0,
    to: 2,
    departedAt: Date.now() - 1_000_000,
    arrivesAt: Date.now() + 1_000_000,
    ...over,
  });
  const cells = (host: HTMLElement) => [
    ...host.querySelectorAll("button[aria-label^='Travel'], button[aria-label^='Building']"),
  ];

  test("draws a button for every building, marks the player's own and says how long each trip takes", async () => {
    const host = await mount(<BuildingMap {...props} />);
    expect(cells(host)).toHaveLength(8);
    expect(host.querySelector("button[aria-label='Building B2, you are here']")).not.toBeNull();
    expect(host.querySelector("button[aria-label='Travel to building B3, 5 seconds']")).not.toBeNull(); // next door
    expect(host.querySelector("button[aria-label='Travel to building B1, 5 seconds']")).not.toBeNull();
    expect(host.querySelector("button[aria-label='Travel to building C1, 7.1 seconds']")).not.toBeNull(); // diagonal
    expect(host.querySelector("button[aria-label='Travel to building A1, 7.1 seconds']")).not.toBeNull();
    expect((host.querySelector("button[aria-label='Building B2, you are here']") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("a building with a duel is red and flashes, and says so; the others are not", async () => {
    const host = await mount(<BuildingMap {...props} duelBuildings={[0, 4]} />);
    const hot = host.querySelector("button[aria-label='Building B2, you are here, a duel is on']");
    expect(hot?.querySelector("span")?.className).toContain("duel-flash");
    expect(hot?.querySelector("span")?.className).toContain("border-red-500");
    expect(host.querySelector("button[aria-label='Travel to building A1, 7.1 seconds, a duel is on']")).not.toBeNull();
    const calm = host.querySelector("button[aria-label='Travel to building B3, 5 seconds']");
    expect(calm?.querySelector("span")?.className).not.toContain("duel-flash");
  });

  test("the delay notice says how much longer the trip takes and can be closed", async () => {
    let closed = 0;
    const host = await mount(<TravelDelayNotice ms={3000} onClose={() => closed++} />);
    expect(host.textContent).toContain("Delayed avoiding the ongoing duel (+3 s)");
    await click(host.querySelector("button[aria-label='Close notice']") as HTMLButtonElement);
    expect(closed).toBe(1);
  });

  test("a trip takes five seconds for every cell of straight-line distance, shown to a tenth of a second", async () => {
    const big = buildingMapFor(20); // 9 × 9
    const host = await mount(<BuildingMap {...props} map={big} here={0} />);
    expect(host.querySelector("button[aria-label='Travel to building A3, 10 seconds']")).not.toBeNull();
    expect(host.querySelector("button[aria-label='Travel to building B2, 7.1 seconds']")).not.toBeNull(); // diagonal
    expect(host.querySelector("button[aria-label='Travel to building C3, 14.1 seconds']")).not.toBeNull(); // (2, 2)
    expect(host.querySelector("button[aria-label='Travel to building A9, 40 seconds']")).not.toBeNull(); // along a row
    expect(host.querySelector("button[aria-label='Travel to building I8, 53.2 seconds']")).not.toBeNull(); // (7, 8)
    expect(host.querySelector("button[aria-label='Travel to building I9, 56.6 seconds']")).not.toBeNull(); // far corner
  });

  test("the trip times follow the player's choice: Stealth takes 1.5 times as long, Nitro two thirds, both normal", async () => {
    const label = (host: HTMLElement, seconds: string) =>
      host.querySelector(`button[aria-label='Travel to building B3, ${seconds} seconds']`);
    expect(label(await mount(<BuildingMap {...props} stealth />), "7.5")).not.toBeNull();
    expect(label(await mount(<BuildingMap {...props} nitro />), "3.3")).not.toBeNull();
    expect(label(await mount(<BuildingMap {...props} stealth nitro />), "5")).not.toBeNull();
  });

  test("a stealth trip of the player's own is drawn marked, a rapid one is not", async () => {
    const marked = (own: Trip) =>
      mount(<BuildingMap {...props} here={null} ownTrip={own} canTravel={false} trips={[]} />).then((h) =>
        h.querySelector("[data-testid='traveller-me'] [data-stealth]"),
      );
    expect(await marked(trip("me", { to: 5, stealth: true }))).not.toBeNull();
    expect(await marked(trip("me", { to: 5 }))).toBeNull();
  });

  test("clicking a building asks to travel there", async () => {
    const asked: number[] = [];
    const host = await mount(<BuildingMap {...props} onTravel={(to) => asked.push(to)} />);
    await click(host.querySelector("button[aria-label='Travel to building C2, 5 seconds']") as HTMLElement);
    expect(asked).toEqual([7]);
  });

  test("aiming a rocket: only buildings within two steps can be clicked, and a click fires there instead of travelling", async () => {
    const big = buildingMapFor(20); // 9 × 9
    const fired: number[] = [];
    const traveled: number[] = [];
    const host = await mount(
      <BuildingMap
        {...props}
        map={big}
        here={0}
        targeting
        onFireRocket={(to) => fired.push(to)}
        onTravel={(to) => traveled.push(to)}
      />,
    );
    expect(host.querySelector("button[aria-label='Fire a rocket at building A3']")).not.toBeNull(); // two steps
    expect(host.querySelector("button[aria-label='Fire a rocket at building C3']")).not.toBeNull(); // diagonal, two steps
    expect(host.querySelector("button[aria-label='Fire a rocket at building A4']")).toBeNull(); // three steps
    expect((host.querySelector("button[aria-label='Building A4, 15 seconds']") as HTMLButtonElement).disabled).toBe(
      true,
    );
    await click(host.querySelector("button[aria-label='Fire a rocket at building A3']") as HTMLElement);
    expect(fired).toEqual([2]);
    expect(traveled).toEqual([]);
  });

  test("a rocket in flight is drawn between its two buildings", async () => {
    const rocket = {
      id: "r1",
      shooterName: "Ann",
      from: 0,
      to: 2,
      firedAt: Date.now() - 500,
      strikesAt: Date.now() + 500,
    };
    const host = await mount(<BuildingMap {...props} rockets={[rocket]} />);
    expect(host.querySelector("[data-testid='rocket-r1']")).not.toBeNull();
    const gone = await mount(<BuildingMap {...props} rockets={[{ ...rocket, strikesAt: Date.now() - 1 }]} />);
    expect(gone.querySelector("[data-testid='rocket-r1']")).toBeNull();
  });

  test("nothing can be clicked when travel is not possible (in a duel, on a trip or disconnected)", async () => {
    const asked: number[] = [];
    const host = await mount(<BuildingMap {...props} canTravel={false} onTravel={(to) => asked.push(to)} />);
    for (const b of cells(host)) expect((b as HTMLButtonElement).disabled).toBe(true);
    await click(host.querySelector("button[aria-label='Travel to building C2, 5 seconds']") as HTMLElement);
    expect(asked).toEqual([]);
  });

  test("while travelling the buildings are named without trip times and the destination is marked", async () => {
    const own = trip("me", { to: 5 });
    const host = await mount(<BuildingMap {...props} here={null} ownTrip={own} canTravel={false} trips={[own]} />);
    expect(host.querySelector("button[aria-label='Building B3'] > span")?.className).toContain("border-dashed");
    expect(host.querySelector("button[aria-label='Building A1'] > span")?.className).not.toContain("border-dashed");
    expect(host.querySelector("button[aria-label='Building B2, you are here']")).toBeNull();
  });

  test("the player's own trip is drawn at once, before the room announces it to everyone", async () => {
    const own = trip("me", { to: 5 });
    const host = await mount(<BuildingMap {...props} here={null} ownTrip={own} canTravel={false} trips={[]} />);
    expect(host.querySelector("[data-testid='traveller-me']")).not.toBeNull();
  });

  test("the player's own dot waits at the destination until the server says they are inside", async () => {
    const own = trip("me", { from: 0, to: 2, departedAt: 1, arrivesAt: 2 });
    const host = await mount(<BuildingMap {...props} here={null} ownTrip={own} canTravel={false} trips={[own]} />);
    const me = host.querySelector("[data-testid='traveller-me']") as HTMLElement;
    expect(Number.parseFloat(me.style.left)).toBeCloseTo((2.5 / 3) * 100, 0); // the third column
  });

  test("the player's own dot is drawn over everyone else's", async () => {
    const own = trip("me");
    const host = await mount(
      <BuildingMap {...props} here={null} ownTrip={own} canTravel={false} trips={[own, trip("bob")]} />,
    );
    const drawn = [...host.querySelectorAll("[data-testid^='traveller-']")].map((t) => t.getAttribute("data-testid"));
    expect(drawn).toEqual(["traveller-bob", "traveller-me"]);
  });

  test("travellers are drawn between their buildings, by name, and nobody else is shown", async () => {
    const host = await mount(<BuildingMap {...props} trips={[trip("bob"), trip("me", { from: 3, to: 5 })]} />);
    const bob = host.querySelector("[data-testid='traveller-bob']") as HTMLElement;
    expect(bob.textContent).toBe("BOB");
    // Halfway from the first column to the third is the middle of the grid: (1 + 0.5) / 3 across, 0.5 / 3 down.
    expect(Number.parseFloat(bob.style.left)).toBeCloseTo(50, 0);
    expect(Number.parseFloat(bob.style.top)).toBeCloseTo((0.5 / 3) * 100, 0);
    expect(host.querySelectorAll("[data-testid^='traveller-']")).toHaveLength(2);
    // The player's own dot has its own colour.
    expect(host.querySelector("[data-testid='traveller-me'] span")?.className).toContain("bg-sky-400");
    expect(bob.querySelector("span")?.className).toContain("bg-rose-500");
  });

  test("a trip that has finished is no longer drawn", async () => {
    const host = await mount(<BuildingMap {...props} trips={[trip("bob", { departedAt: 1, arrivesAt: 2 })]} />);
    expect(host.querySelector("[data-testid='traveller-bob']")).toBeNull();
  });

  test("travellers move along with the animation frames", async () => {
    const t = trip("bob", { departedAt: Date.now() - 5_000, arrivesAt: Date.now() + 5_000 });
    const host = await mount(<BuildingMap {...props} trips={[t]} />);
    const before = Number.parseFloat((host.querySelector("[data-testid='traveller-bob']") as HTMLElement).style.left);
    const realNow = Date.now;
    Date.now = () => realNow() + 4_000;
    try {
      await act(async () => frames.splice(0).forEach((f) => f()));
    } finally {
      Date.now = realNow;
    }
    const after = Number.parseFloat((host.querySelector("[data-testid='traveller-bob']") as HTMLElement).style.left);
    expect(after).toBeGreaterThan(before + 10);
  });

  test("the server's clock, not the browser's, decides where a traveller is", async () => {
    const t = trip("bob", { departedAt: Date.now() - 1_000_000, arrivesAt: Date.now() + 1_000_000 });
    const host = await mount(<BuildingMap {...props} trips={[t]} clockOffsetMs={900_000} />);
    // The server is 900 s ahead: the trip is 95% done.
    expect(
      Number.parseFloat((host.querySelector("[data-testid='traveller-bob']") as HTMLElement).style.left),
    ).toBeGreaterThan(75);
  });

  test("the frames stop once the last trip has arrived, and run while one is still under way", async () => {
    const realNow = Date.now;
    const running = trip("bob", { departedAt: realNow() - 5_000, arrivesAt: realNow() + 5_000 });
    await mount(<BuildingMap {...props} trips={[running]} />);
    await act(async () => frames.splice(0).forEach((f) => f()));
    expect(frames.length).toBeGreaterThan(0); // still moving: the next frame is asked for
    Date.now = () => realNow() + 6_000;
    try {
      await act(async () => frames.splice(0).forEach((f) => f()));
      expect(frames).toHaveLength(0); // arrived: nothing more is drawn
    } finally {
      Date.now = realNow;
    }
  });

  test("no frames are run when nobody is travelling", async () => {
    await mount(<BuildingMap {...props} />);
    expect(frames).toHaveLength(0);
  });

  test("every building shows its name, on any map", async () => {
    const host = await mount(<BuildingMap {...props} />);
    expect(cells(host).map((b) => b.textContent)).toEqual(["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2"]);
    for (const players of [20, 30, 100]) {
      const big = await mount(<BuildingMap {...props} map={buildingMapFor(players)} here={10} />);
      expect(cells(big)).toHaveLength(buildingMapFor(players).count);
      expect(cells(big).every((b) => b.textContent !== "")).toBe(true);
    }
  });
});

describe("MatchHeader", () => {
  const me = (over: Partial<SelfState> = {}): SelfState => ({
    username: "Chris",
    buildingId: 4,
    trip: null,
    hpHalf: 37, // 18.5
    maxHpHalf: 44, // 22
    weaponBonus: 2,
    armorBonus: 1,
    inventory: { heal_minor: 2, haste: 1 },
    nitroUntil: null,
    ...over,
  });
  const info: MatchInfo = { playersAlive: 6, playersTotal: 10, endsAt: Date.now() + 600_000, buildingCount: 42 };
  const props = {
    self: me(),
    matchInfo: info,
    clockOffsetMs: 0,
    announcements: [],
    connected: true,
    superseded: false,
    onReconnect: () => {},
  };
  const text = (host: HTMLElement, id: string) => host.querySelector(`[data-testid='${id}']`)?.textContent;

  test("shows the name, whole hit points with a health bar, the gear and how many players are left", async () => {
    const host = await mount(<MatchHeader {...props} />);
    expect(host.textContent).toContain("Chris");
    expect(text(host, "my-hp")).toBe("18 / 22");
    expect(host.querySelector("[role='progressbar']")?.getAttribute("aria-valuenow")).toBe("84");
    expect(text(host, "my-weapon")).toBe("Weapon +2");
    expect(text(host, "my-armor")).toBe("Armor +1");
    expect(text(host, "players-left")).toBe("6 of 10");
  });

  test("lists all seven consumables in order, the count beside each name, greyed when there are none", async () => {
    const host = await mount(<MatchHeader {...props} />);
    const badges = [...host.querySelectorAll("[data-testid^='badge-']")];
    expect(badges.map((b) => b.getAttribute("data-testid"))).toEqual([
      "badge-heal_minor",
      "badge-heal_medium",
      "badge-heal_large",
      "badge-haste",
      "badge-chicken",
      "badge-rocket",
      "badge-nitro",
    ]);
    expect(text(host, "badge-heal_minor")).toBe("3D4 Heal2");
    expect(badges[0].className).not.toContain("opacity-40");
    expect(text(host, "badge-chicken")).toBe("Chicken0");
    expect(badges[4].className).toContain("opacity-40");
    expect(text(host, "badge-heal_medium")).toBe("6D4 Heal0");
  });

  test("the rocket badge is a button that aims only with a rocket and while allowed; clicking it toggles aiming", async () => {
    let aimed = 0;
    const withRocket = me({ inventory: { rocket: 1 } });
    const host = await mount(<MatchHeader {...props} self={withRocket} onAimRocket={() => aimed++} />);
    await click(host.querySelector("[data-testid='badge-rocket'] button") as HTMLElement);
    expect(aimed).toBe(1);
    const none = await mount(<MatchHeader {...props} self={me()} onAimRocket={() => aimed++} />);
    expect(none.querySelector("[data-testid='badge-rocket'] button")).toBeNull(); // no rocket
    const blocked = await mount(<MatchHeader {...props} self={withRocket} />);
    expect(blocked.querySelector("[data-testid='badge-rocket'] button")).toBeNull(); // in a duel or on a trip
    const aiming = await mount(<MatchHeader {...props} self={withRocket} onAimRocket={() => {}} aiming />);
    expect(aiming.querySelector("[data-testid='badge-rocket'] button")?.textContent).toBe("Pick target");
  });

  test("the movement slider offers Rapid and Stealth and reports the choice; without a handler it is not shown", async () => {
    const chosen: boolean[] = [];
    const host = await mount(<MatchHeader {...props} stealth={false} onStealthChange={(v) => chosen.push(v)} />);
    const buttons = [...host.querySelectorAll("[data-testid='movement-choice'] button")] as HTMLElement[];
    expect(buttons.map((b) => b.textContent)).toEqual(["Rapid", "Stealth"]);
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
    await click(buttons[1]);
    expect(chosen).toEqual([true]);
    expect((await mount(<MatchHeader {...props} />)).querySelector("[data-testid='movement-choice']")).toBeNull();
  });

  test("the nitro badge is a button only with a nitro, outside a duel and while none runs; while one runs it counts down", async () => {
    let used = 0;
    const withNitro = me({ inventory: { nitro: 1 } });
    const host = await mount(<MatchHeader {...props} self={withNitro} onUseNitro={() => used++} />);
    await click(host.querySelector("[data-testid='badge-nitro'] button") as HTMLElement);
    expect(used).toBe(1);
    expect(
      (await mount(<MatchHeader {...props} self={me()} onUseNitro={() => used++} />)).querySelector(
        "[data-testid='badge-nitro'] button",
      ),
    ).toBeNull();
    expect(
      (await mount(<MatchHeader {...props} self={withNitro} />)).querySelector("[data-testid='badge-nitro'] button"),
    ).toBeNull();
    const running = me({ inventory: { nitro: 1 }, nitroUntil: Date.now() + 12_000 });
    const idle = await mount(<MatchHeader {...props} self={running} onUseNitro={() => used++} />);
    expect(idle.querySelector("[data-testid='nitro-active']")).toBeNull(); // the countdown shows only when told Nitro runs
    const active = await mount(<MatchHeader {...props} self={running} nitroActive />);
    expect(text(active, "nitro-active")).toMatch(/^Nitro 1[23]s$/);
  });

  test("the kill feed shows each kill with its time, newest last in reading order", async () => {
    const at = new Date(2026, 0, 1, 9, 5, 7).getTime();
    const announcements = [
      { id: 1, at, text: "Ann killed Bob." },
      { id: 2, at: at + 61_000, text: "Bob killed Cy." },
    ];
    const host = await mount(<MatchHeader {...props} announcements={announcements} />);
    const lines = [...(host.querySelector("[aria-label='Recent kills']")?.querySelectorAll("li") ?? [])];
    // Laid out bottom-up (newest first in the markup) so that whole lines of the latest kills are the ones shown.
    expect(lines.map((l) => l.textContent)).toEqual(["09:06:08 Bob killed Cy.", "09:05:07 Ann killed Bob."]);
  });

  test("the ? button shows the rules until closed", async () => {
    const host = await mount(<MatchHeader {...props} />);
    expect(host.querySelector("[role='dialog']")).toBeNull();
    await click(host.querySelector("button[aria-label='How to play']") as HTMLElement);
    expect(host.querySelector("[role='dialog']")?.textContent).toContain(RULES_TEXT);
    await click(button(host, "Close"));
    expect(host.querySelector("[role='dialog']")).toBeNull();
    await click(host.querySelector("button[aria-label='How to play']") as HTMLElement);
    await act(async () => void window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));
    expect(host.querySelector("[role='dialog']")).toBeNull();
  });

  test("the help gives the numbers the game is set to, not copies of them", async () => {
    const host = await mount(<MatchHeader {...props} />);
    await click(host.querySelector("button[aria-label='How to play']") as HTMLElement);
    const text = host.querySelector("[role='dialog']")?.textContent ?? "";
    const { HEAL_DICE: heals, HEAL_DIE_SIDES: sides, ROCKET } = ITEM_CONFIG;
    expect(text).toContain(`Flee opens in round ${DUEL_CONFIG.FLEE_FROM_ROUND}`);
    expect(text).toContain(`works ${DUEL_CONFIG.FLEE_FIRST_CHANCE_PCT}% of the time`);
    expect(text).toContain(
      `${heals.heal_minor}D${sides}, ${heals.heal_medium}D${sides} and ${heals.heal_large}D${sides} Heals`,
    );
    expect(text).toContain(`Stealth takes ${MOVEMENT.STEALTH_FACTOR} times as long`);
    expect(text).toContain(`up to ${ROCKET.RANGE_STEPS} steps away`);
    expect(text).toContain(`${ROCKET.DAMAGE_DICE}d${ROCKET.DAMAGE_DIE_SIDES} damage`);
  });

  test("the rules dialog takes focus, keeps Tab on its button and gives focus back on close", async () => {
    const host = await mount(<MatchHeader {...props} />);
    const opener = host.querySelector("button[aria-label='How to play']") as HTMLElement;
    opener.focus();
    await click(opener);
    expect(document.activeElement).toBe(button(host, "Close"));
    const tab = new window.KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    await act(async () => void window.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button(host, "Close"));
    await click(button(host, "Close"));
    expect(document.activeElement).toBe(opener);
  });

  test("a header that renders again while the rules are open does not pull focus back to Close", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<MatchHeader {...props} />));
    await click(host.querySelector("button[aria-label='How to play']") as HTMLElement);
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    // A kill is announced: the header renders again, and the rules dialog gets a new `onClose` function.
    await act(async () =>
      root.render(<MatchHeader {...props} announcements={[{ id: 1, at: 0, text: "A killed B." }]} />),
    );
    expect(document.activeElement).toBe(elsewhere);
  });

  test("says nothing about a good connection, and offers to play here when another tab took over", async () => {
    expect(text(await mount(<MatchHeader {...props} />), "connection-problem")).toBeUndefined();
    expect(text(await mount(<MatchHeader {...props} connected={false} />), "connection-problem")).toBe(
      "🔴 Reconnecting...",
    );
    let reconnects = 0;
    const host = await mount(
      <MatchHeader {...props} connected={false} superseded={true} onReconnect={() => reconnects++} />,
    );
    await click(button(host, "Play in this tab"));
    expect(reconnects).toBe(1);
  });

  test("before the first sync it shows placeholders and no clock", async () => {
    const host = await mount(<MatchHeader {...props} self={null} matchInfo={null} />);
    expect(host.textContent).toContain("Syncing...");
    expect(text(host, "my-hp")).toBe("–");
    expect(text(host, "players-left")).toBeUndefined();
  });
});

describe("FoundPopup", () => {
  test("lists what was found and closes with Exit or Escape", async () => {
    let exits = 0;
    const items = [
      { kind: "weapon", bonus: 2 },
      { kind: "haste", bonus: 0 },
    ] as const;
    const host = await mount(<FoundPopup items={items} onExit={() => exits++} />);
    const lines = [...host.querySelectorAll("li")].map((l) => l.textContent);
    expect(lines).toEqual(["Weapon +2", "Haste"]);
    expect(document.activeElement?.textContent).toBe("Exit");
    await click(button(host, "Exit"));
    await act(async () => void window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" })));
    expect(exits).toBe(2);
  });
});
