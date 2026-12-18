/**
 * Render tests for the duel screen: fighters and health, the round log wording, the countdown and the
 * lock once a choice could no longer reach the room in time. Rendered to static HTML (effects do not run).
 */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ConsumableKind, Inventory } from "shared/item-config";
import type { BattleState, DuelFighter, DuelRound } from "shared/protocol";
import { BattleModal } from "../components/BattleModal";
import type { DuelOver } from "../hooks/useGameRoom";

const fighter = (id: string, username: string, over: Partial<DuelFighter> = {}): DuelFighter => ({
  id,
  username,
  attack: 5,
  defense: 4,
  stamina: 3,
  maxHpHalf: 20,
  startHpHalf: 20,
  drHalf: 0,
  ...over,
});

const battle = (over: Partial<BattleState> = {}, now = Date.now()): BattleState => ({
  id: "b1",
  buildingId: 3,
  player1Id: "me",
  player2Id: "bob",
  fighters: [fighter("me", "Me"), fighter("bob", "Bob")],
  rounds: [],
  round: 1,
  roundStartedAt: now,
  roundEndsAt: now + 2750,
  roundMs: 2750,
  status: "ACTIVE",
  myAction: null,
  uses: [],
  ...over,
});

const render = (
  b: BattleState,
  opts: {
    offset?: number;
    latency?: number;
    inventory?: Inventory;
    onUseItem?: (kind: ConsumableKind) => void;
    onPause?: (paused: boolean) => void;
  } = {},
) =>
  renderToStaticMarkup(
    <BattleModal
      myId="me"
      battle={b}
      where="D1"
      clockOffsetMs={opts.offset ?? 0}
      latencyMs={opts.latency ?? 0}
      onAction={() => {}}
      inventory={opts.inventory ?? {}}
      onUseItem={opts.onUseItem ?? (() => {})}
      onPause={opts.onPause}
    />,
  );

/** The opening tags of the Attack and Flee buttons (the only buttons that say whether they are chosen), and how many are disabled. */
const actionButtons = (html: string) => (html.match(/<button[^>]*aria-pressed[^>]*>/g) ?? []) as string[];
const disabledActionButtons = (html: string) => actionButtons(html).filter((tag) => tag.includes('disabled=""')).length;
/** The opening tag of the item button with this name. */
const itemButton = (html: string, name: string) =>
  html.match(new RegExp(`<button[^>]*>(?=<span[^>]*>${name}<)`))?.[0] ?? "";
const isDisabled = (tag: string) => tag.includes('disabled=""');

const attackRound: DuelRound = {
  round: 1,
  firstAttackerId: "me",
  actions: { me: "ATTACK", bob: "ATTACK" },
  uses: [],
  attacks: [
    {
      attackerId: "me",
      defenderId: "bob",
      damageHalf: 3,
      defenderHpHalf: 17,
    },
    {
      attackerId: "bob",
      defenderId: "me",
      damageHalf: 0,
      defenderHpHalf: 20,
    },
  ],
  fledIds: [],
};

describe("BattleModal", () => {
  test("shows both fighters, the round and the building", () => {
    const html = render(battle());
    expect(html).toContain("Duel in building D1");
    expect(html).toContain("Round 1");
    expect(html).toContain("Me (you)");
    expect(html).toContain("Bob");
    expect(html).toContain("10 / 10");
  });

  test("each fighter's health bar is on their own side: the player's first, the opponent's last, the buttons between", () => {
    const html = render(battle());
    const mine = html.indexOf('data-testid="my-health"');
    const theirs = html.indexOf('data-testid="their-health"');
    const attack = html.indexOf(">Attack<");
    expect(mine).toBeGreaterThan(-1);
    expect(mine).toBeLessThan(attack);
    expect(attack).toBeLessThan(theirs);
    // The player is on the left even when the room lists them second.
    const swapped = render(battle({ fighters: [fighter("bob", "Bob"), fighter("me", "Me")] }));
    expect(swapped.indexOf('data-testid="my-health"')).toBeLessThan(swapped.indexOf('data-testid="their-health"'));
    expect(swapped).toMatch(/data-testid="my-health"[\s\S]*Me \(you\)[\s\S]*data-testid="their-health"[\s\S]*Bob/);
  });

  test("no stats are shown under the names", () => {
    const html = render(battle());
    expect(html).not.toMatch(/ATK|DEF|STA/);
  });

  test("health follows the resolved rounds; the number beside a bar is a whole number, rounded down, and the log keeps the real damage", () => {
    const html = render(battle({ rounds: [attackRound], round: 2 }));
    expect(html).toContain("8 / 10"); // 8.5 hit points left
    expect(html).not.toContain("8.5");
    expect(html).toContain("10 / 10");
    expect(html).toContain("Bob health");
    expect(html).toContain("R1: Me hits Bob for 1.5 damage.");
  });

  test("health starts from the hit points a fighter brought, not their maximum", () => {
    const html = render(battle({ fighters: [fighter("me", "Me", { startHpHalf: 7 }), fighter("bob", "Bob")] }));
    expect(html).toContain("3 / 10"); // 3.5 hit points, shown rounded down
    expect(html).toContain("10 / 10");
    expect(html).toContain('aria-valuenow="35"'); // the bar itself is exact
  });

  test("the log is one plain line for each hit, each flee and each item", () => {
    const fled: DuelRound = {
      round: 2,
      firstAttackerId: "bob",
      actions: { me: "FLEE", bob: "ATTACK" },
      uses: [],
      attacks: [],
      fledIds: ["me"],
    };
    const html = render(battle({ rounds: [attackRound, fled], round: 3 }));
    expect(html).toContain("R1: Me hits Bob for 1.5 damage.");
    expect(html).toContain("R1: Bob hits Me for 0 damage.");
    expect(html).toContain("R2: Me flees.");
    expect(html).not.toContain("&gt;"); // no ">" in front of the lines
    expect(html).not.toContain("Choose Attack or Flee...");
  });

  test("a fighter who tried to flee but was defeated is reported", () => {
    const r: DuelRound = {
      round: 1,
      firstAttackerId: "bob",
      actions: { me: "FLEE", bob: "ATTACK" },
      uses: [],
      fledIds: [],
      attacks: [
        {
          attackerId: "bob",
          defenderId: "me",
          damageHalf: 20,
          defenderHpHalf: 0,
        },
      ],
    };
    const html = render(battle({ rounds: [r], round: 2 }));
    expect(html).toContain("R1: Me tried to flee but was defeated.");
    expect(html).toContain("0 / 10");
  });

  test("the live region for a screen reader has no seconds, and the visible hint does", () => {
    const html = render(battle());
    expect(html).toContain("No choice yet: you will attack in 3s.");
    const live = html.match(/<p[^>]*aria-live="polite"[^>]*>([^<]*)<\/p>/)?.[1];
    expect(live).toBe("No choice yet: you will attack when the round ends.");
  });

  test("an empty log prompts for a choice", () => {
    expect(render(battle())).toContain("Choose Attack or Flee...");
  });

  test("with no choice yet the player is told they will attack", () => {
    expect(render(battle())).toContain("No choice yet: you will attack in 3s.");
  });

  test("the chosen action is marked and described", () => {
    const atk = render(battle({ myAction: "ATTACK" }));
    expect(atk).toContain("You will attack this round.");
    const flee = render(battle({ myAction: "FLEE" }));
    expect(flee).toContain("You will flee at the end of this round");
    expect(flee).toMatch(/aria-pressed="true"[^>]*>Flee/);
    expect(flee).toMatch(/aria-pressed="false"[^>]*>Attack/);
  });

  test("a full bar at the round start, with the buttons enabled", () => {
    const html = render(battle({ round: 3 }));
    expect(html).toContain('aria-valuenow="100"');
    expect(actionButtons(html)).toHaveLength(2);
    expect(disabledActionButtons(html)).toBe(0);
  });

  test("Flee is closed before round 3 and says when it opens; Attack stays open", () => {
    for (const round of [1, 2]) {
      const html = render(battle({ round }));
      expect(disabledActionButtons(html)).toBe(1);
      expect(html).toMatch(/disabled=""[^>]*>Flee \(from round 3\)/);
    }
  });

  test("Flee shows its chance: 50% on the first try, 100% after a failed one, with the failure in the log", () => {
    expect(render(battle({ round: 3 }))).toContain("Flee (50%)");
    const failed: DuelRound = { ...attackRound, round: 3, failedFleeIds: ["me"] };
    const html = render(battle({ rounds: [failed], round: 4 }));
    expect(html).toContain("Flee (100%)");
    expect(html).toContain("Me tried to flee but failed.");
    expect(html).not.toContain("tried to flee but was defeated");
  });

  test("once the round is over the bar is empty and the buttons lock", () => {
    const now = Date.now();
    const html = render(battle({ roundStartedAt: now - 4000, roundEndsAt: now - 1000, myAction: "FLEE" }));
    expect(html).toContain("Locked in: you will flee this round.");
    expect(disabledActionButtons(html)).toBe(2);
    expect(html).toContain('data-testid="round-timer"');
    expect(html).toMatch(/data-testid="round-timer"[^>]*aria-valuenow="0"/);
  });

  test("a slow connection ends the bar early", () => {
    // 800 ms one way: the bar ends 550 ms (800 minus the 250 ms grace) before the round does.
    const now = Date.now();
    const html = render(battle({ roundStartedAt: now - 2300, roundEndsAt: now + 450 }), { latency: 800 });
    expect(html).toContain("Locked in");
  });

  test("the server clock offset moves the deadline", () => {
    const now = Date.now();
    const b = battle({ roundStartedAt: now, roundEndsAt: now + 2750 });
    // Client clock 5 s behind the server: the server's time is already past the round's end.
    expect(render(b, { offset: 5000 })).toContain("Locked in");
    expect(render(b, { offset: 0 })).not.toContain("Locked in");
  });

  describe("after the player defeats the other fighter", () => {
    const over = (loot: DuelOver["loot"] = []): DuelOver => ({ loserId: "bob", opponentName: "Bob", log: "x", loot });
    const renderOver = (o: DuelOver, onExit?: () => void) =>
      renderToStaticMarkup(
        <BattleModal
          myId="me"
          battle={battle({ rounds: [attackRound], round: 2 })}
          where="D1"
          clockOffsetMs={0}
          latencyMs={0}
          onAction={() => {}}
          inventory={{ haste: 1 }}
          onUseItem={() => {}}
          over={o}
          onExit={onExit}
        />,
      );

    test("the duel stays on screen with its health bars and log, and says who was defeated", () => {
      const html = renderOver(over());
      expect(html).toContain("Duel in building D1");
      expect(html).toContain('data-testid="my-health"');
      expect(html).toContain('data-testid="their-health"');
      expect(html).toContain("R1: Me hits Bob for 1.5 damage.");
      expect(html).toContain("Victory!");
      expect(html).toContain("You defeated Bob.");
      expect(html).toContain("The duel is over. Exit when you are ready.");
    });

    test("the item buttons are replaced by the loot, where the consumables were, and an Exit button", () => {
      const html = renderOver(
        over([
          { source: "building", items: [{ kind: "armor", bonus: 2 }] },
          {
            source: "defeated",
            items: [
              { kind: "haste", bonus: 0 },
              { kind: "weapon", bonus: 1 },
            ],
          },
        ]),
      );
      expect(html).toContain('data-testid="duel-result"');
      expect(html).toContain("Found in the building: ");
      expect(html).toContain("Armor +2");
      expect(html).toContain("Taken from Bob: ");
      expect(html).toContain("Haste, Weapon +1");
      expect(html).toContain(">Exit<");
      // No item buttons any more, whatever the player carries.
      expect(html).not.toContain("3D4 Heal");
      expect(html).not.toContain(">Items<");
      expect(html).not.toContain("×1");
    });

    test("with nothing taken it says so", () => {
      expect(renderOver(over())).toContain("You took nothing.");
    });

    test("Attack and Flee are locked and the round bar is empty", () => {
      const html = renderOver(over());
      expect(disabledActionButtons(html)).toBe(2);
      expect(html).toMatch(/data-testid="round-timer"[^>]*aria-valuenow="0"/);
    });

    test("only the Exit button is live: it is a plain button, not disabled", () => {
      const html = renderOver(over());
      const exit = html.match(/<button[^>]*>(?=Exit<)/)?.[0] ?? "";
      expect(exit).not.toBe("");
      expect(isDisabled(exit)).toBe(false);
    });

    test("an ordinary duel has no result panel and no Exit button", () => {
      const html = render(battle());
      expect(html).not.toContain("duel-result");
      expect(html).not.toContain(">Exit<");
    });
  });

  describe("the match timer", () => {
    test("shows over the duel when the match's end is known, and not otherwise", () => {
      const render2 = (endsAt?: number) =>
        renderToStaticMarkup(
          <BattleModal
            myId="me"
            battle={battle()}
            where="D1"
            clockOffsetMs={0}
            latencyMs={0}
            onAction={() => {}}
            inventory={{}}
            onUseItem={() => {}}
            endsAt={endsAt}
          />,
        );
      expect(render2()).not.toContain("Match time left");
      const html = render2(Date.now() + 14 * 60_000 + 30_000);
      expect(html).toContain("Match time left");
      expect(html).toMatch(/14:[23]\d/);
    });
  });

  describe("items", () => {
    const heal = { playerId: "me", kind: "heal_minor" as const, healedHalf: 4, hpHalf: 14 };

    test("all five kinds are always listed as buttons, with a count and what they do; the ones the player has none of are greyed out", () => {
      const html = render(battle(), { inventory: { heal_minor: 2, haste: 1 } });
      for (const name of ["3D4 Heal", "6D4 Heal", "9D4 Heal", "Haste", "Chicken"]) expect(html).toContain(name);
      expect(html).toContain("×2");
      expect(html).toContain("Restores 3d4 hit points now.");
      expect(isDisabled(itemButton(html, "Haste"))).toBe(false);
      expect(isDisabled(itemButton(html, "6D4 Heal"))).toBe(true);
      expect(isDisabled(itemButton(html, "Chicken"))).toBe(true);
      // With nothing carried the section is still there.
      const none = render(battle());
      expect(none).toContain("Items");
      expect(none).toContain("Haste");
      expect(isDisabled(itemButton(none, "Haste"))).toBe(true);
      expect(none).not.toContain("One item per round");
    });

    test("the opponent's items and gear are never shown", () => {
      const html = render(battle(), { inventory: { chicken: 1 } });
      expect(html).not.toMatch(/weapon|armor/i);
      expect(html).not.toMatch(/\bvs\b/); // no attack totals either
    });

    test("an item can be used while there is time, and not once the round is over", () => {
      const html = render(battle(), { inventory: { haste: 1 } });
      expect(isDisabled(itemButton(html, "Haste"))).toBe(false);
      const now = Date.now();
      const late = render(battle({ roundStartedAt: now - 4000, roundEndsAt: now - 1000 }), { inventory: { haste: 1 } });
      expect(isDisabled(itemButton(late, "Haste"))).toBe(true);
    });

    test("after using one the other items lock for the round", () => {
      const html = render(battle({ uses: [{ playerId: "me", kind: "haste", healedHalf: 0, hpHalf: 20 }] }), {
        inventory: { heal_minor: 1, chicken: 1 },
      });
      expect(isDisabled(itemButton(html, "Chicken"))).toBe(true);
      expect(isDisabled(itemButton(html, "3D4 Heal"))).toBe(true);
      expect(isDisabled(itemButton(html, "Haste"))).toBe(true);
      expect(html).toContain("You will strike first, twice, this round.");
    });

    test("haste locks Attack in and chicken locks Flee in: neither button can be changed", () => {
      const hasted = render(battle({ uses: [{ playerId: "me", kind: "haste", healedHalf: 0, hpHalf: 20 }] }));
      expect(disabledActionButtons(hasted)).toBe(2);
      expect(hasted).toMatch(/aria-pressed="true"[^>]*>Attack/);
      const chicken = render(battle({ uses: [{ playerId: "me", kind: "chicken", healedHalf: 0, hpHalf: 20 }] }));
      expect(disabledActionButtons(chicken)).toBe(2);
      expect(chicken).toMatch(/aria-pressed="true"[^>]*>Flee/);
    });

    test("the opponent's use does not lock mine", () => {
      const html = render(battle({ uses: [{ playerId: "bob", kind: "haste", healedHalf: 0, hpHalf: 20 }] }), {
        inventory: { chicken: 1 },
      });
      expect(isDisabled(itemButton(html, "Chicken"))).toBe(false);
    });

    test("a heal cannot be used at full health, and a heal changes the hit points at once", () => {
      const full = render(battle(), { inventory: { heal_minor: 1 } });
      expect(isDisabled(itemButton(full, "3D4 Heal"))).toBe(true);
      const hurt = render(battle({ fighters: [fighter("me", "Me", { startHpHalf: 10 }), fighter("bob", "Bob")] }), {
        inventory: { heal_minor: 1 },
      });
      expect(isDisabled(itemButton(hurt, "3D4 Heal"))).toBe(false);
      const after = render(
        battle({ fighters: [fighter("me", "Me", { startHpHalf: 10 }), fighter("bob", "Bob")], uses: [heal] }),
      );
      expect(after).toContain("7 / 10");
    });

    test("chicken marks the round as a flee and locks the buttons", () => {
      const html = render(battle({ uses: [{ playerId: "me", kind: "chicken", healedHalf: 0, hpHalf: 20 }] }));
      expect(html).toContain("You will flee at the end of this round and nothing can hit you.");
      expect(html).toMatch(/aria-pressed="true"[^>]*>Flee/);
      expect(disabledActionButtons(html)).toBe(2);
    });

    test("uses are in the log, for resolved rounds and for the one being played", () => {
      const past: DuelRound = { ...attackRound, uses: [heal] };
      const html = render(
        battle({ rounds: [past], round: 2, uses: [{ playerId: "bob", kind: "chicken", healedHalf: 0, hpHalf: 20 }] }),
      );
      expect(html).toContain("R1: Me used 3D4 Heal (+2 HP)"); // the real amount, not a rounded one
      expect(html).toContain("R2: Bob used Chicken");
      expect(html).not.toContain("Choose Attack or Flee...");
    });
  });
});

describe("pausing (dev only)", () => {
  const pauseButton = (html: string) => html.match(/<button[^>]*data-testid="pause-button"[^>]*>[^<]*/)?.[0] ?? "";

  test("there is no Pause button unless the room allows this player to pause", () => {
    expect(pauseButton(render(battle()))).toBe("");
  });

  test("a running duel offers Pause", () => {
    const button = pauseButton(render(battle(), { onPause: () => {} }));
    expect(button).toContain("Pause");
    expect(button).toContain('aria-pressed="false"');
  });

  test("a paused duel offers Resume, locks every choice and holds the round bar where it stopped", () => {
    const now = Date.now();
    // Paused 1s into a 2.75s round, which is long ago by the client's clock: the bar must not have moved on.
    const html = render(battle({ roundStartedAt: now - 60_000, roundEndsAt: now - 57_250, pausedAt: now - 59_000 }), {
      onPause: () => {},
      inventory: { heal_minor: 2 },
    });
    expect(pauseButton(html)).toContain("Resume");
    expect(disabledActionButtons(html)).toBe(2);
    expect(isDisabled(itemButton(html, "3D4 Heal"))).toBe(true);
    expect(html).toContain("The duel is paused");
    expect(html).toMatch(/data-testid="round-timer"[^>]*aria-valuenow="64"/); // 1.75s of 2.75s is left
  });
});
