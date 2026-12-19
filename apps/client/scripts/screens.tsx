/**
 * Renders the game's screens with sample states and saves screenshots, to look at a screen without playing a match.
 *
 *   bun run screens            every sample
 *   bun run screens match duel only these samples (names as listed by `bun run screens --list`)
 *
 * It builds the client's CSS (`vite build`), renders each sample with the real components (React's static renderer, so
 * nothing is interactive and timers do not run), and saves a desktop (1280 x 900) and a phone (390 x 844) picture of
 * each to `apps/client/.screens/<sample>-<desktop|phone>.png`, plus the HTML page they were taken from. The folder is
 * git-ignored. It needs Playwright with its Chromium (not a dependency of this repository: install it with
 * `bunx playwright install chromium` on a machine that lacks it). Samples are defined below: add one when a screen gains
 * a state worth looking at.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildingMapFor, buildingMapOfSize, type BuildingMap as MapSize } from "shared/building-map";
import type { BattleState, Rocket, SelfState } from "shared/protocol";
import { BattleModal } from "../src/components/BattleModal";
import { BattleResultModal } from "../src/components/BattleResultModal";
import { BuildingMap } from "../src/components/BuildingMap";
import { ErrorPanel } from "../src/components/ErrorPanel";
import { FoundPopup } from "../src/components/FoundPopup";
import { JoinErrorScreen } from "../src/components/JoinErrorScreen";
import { LobbyScreen } from "../src/components/LobbyScreen";
import { MatchEndScreen } from "../src/components/MatchEndScreen";
import { MatchHeader, RulesDialog } from "../src/components/MatchHeader";
import { MatchLayout } from "../src/components/MatchLayout";
import { SignInScreen } from "../src/components/SignInScreen";
import { StatChoiceScreen } from "../src/components/StatChoiceScreen";
import { TravelDelayNotice } from "../src/components/TravelDelayNotice";
import { UpdateRequired } from "../src/components/UpdateRequired";

const CLIENT = join(import.meta.dir, "..");
const OUT = join(CLIENT, ".screens");
const now = Date.now();
const map = buildingMapFor(10);

const self = (over: Partial<SelfState> = {}): SelfState => ({
  username: "Chris the Destroyer",
  buildingId: 14,
  trip: null,
  hpHalf: 37,
  maxHpHalf: 44,
  weaponBonus: 2,
  armorBonus: 1,
  inventory: { heal_minor: 2, haste: 1 },
  nitroUntil: null,
  ...over,
});
const match = (minutesLeft: number) => ({
  playersAlive: 6,
  playersTotal: 10,
  buildingCount: map.count,
  endsAt: now + minutesLeft * 60_000,
});
const kill = (id: number, secondsAgo: number, text: string) => ({ id, at: now - secondsAgo * 1000, text });
const kills = [kill(1, 95, "loadbot5 killed loadbot3."), kill(2, 41, "Bob killed loadbot7.")];
/** More kills than the feed has room for: the oldest go off its top. */
const manyKills = [
  "loadbot5 killed loadbot3.",
  "Bob killed loadbot7.",
  "loadbot1 killed loadbot9.",
  "Ann killed loadbot2.",
  "loadbot5 killed loadbot8.",
  "Bob killed loadbot4.",
  "Ann killed loadbot6.",
].map((text, i) => kill(i + 1, 300 - i * 40, text));
const trips = [{ playerId: "bob", username: "Bob", from: 3, to: 4, departedAt: now - 2000, arrivesAt: now + 3000 }];

/** The match screen as `App` lays it out (`MatchLayout`): the header, then the map, with anything shown over them. */
function matchScreen(
  s: SelfState,
  opts: {
    minutesLeft?: number;
    connected?: boolean;
    superseded?: boolean;
    over?: ReactElement;
    kills?: typeof kills;
    map?: MapSize;
    trips?: typeof trips;
    duelBuildings?: number[];
    rockets?: Rocket[];
    aiming?: boolean;
  } = {},
) {
  return (
    <MatchLayout>
      <MatchHeader
        self={s}
        matchInfo={match(opts.minutesLeft ?? 12.7)}
        clockOffsetMs={0}
        announcements={opts.kills ?? kills}
        connected={opts.connected ?? true}
        superseded={opts.superseded ?? false}
        onReconnect={() => {}}
        onAimRocket={(s.inventory.rocket ?? 0) > 0 ? () => {} : undefined}
        aiming={opts.aiming}
      />
      <BuildingMap
        map={opts.map ?? map}
        selfId="me"
        here={s.buildingId}
        ownTrip={s.trip}
        trips={opts.trips ?? trips}
        duelBuildings={opts.duelBuildings}
        rockets={opts.rockets}
        targeting={opts.aiming}
        clockOffsetMs={0}
        canTravel={s.trip === null}
        onTravel={() => {}}
      />
      {opts.over}
    </MatchLayout>
  );
}

const fighter = (id: string, username: string, stamina: number, startHpHalf: number) => ({
  id,
  username,
  maxHpHalf: 2 * (25 + 3 * stamina),
  startHpHalf,
});
const duel = (): BattleState =>
  ({
    id: "b1",
    buildingId: 14,
    player1Id: "me",
    player2Id: "bob",
    fighters: [fighter("me", "Chris the Destroyer", 3, 37), fighter("bob", "Bob", 4, 44)],
    rounds: [
      {
        round: 1,
        firstAttackerId: "bob",
        actions: { me: "ATTACK", bob: "ATTACK" },
        uses: [],
        fledIds: [],
        attacks: [
          { attackerId: "bob", defenderId: "me", damageHalf: 3, defenderHpHalf: 34 },
          { attackerId: "me", defenderId: "bob", damageHalf: 21, defenderHpHalf: 23 },
        ],
      },
    ],
    round: 2,
    roundStartedAt: now - 1000,
    roundEndsAt: now + 1750,
    roundMs: 2750,
    status: "ACTIVE",
    myAction: null,
    uses: [],
  }) as unknown as BattleState;
/** A duel in round 4: I tried to flee in round 3 and failed (so Flee now says 100%), and have used Haste this round. */
const lateDuel = (): BattleState => {
  const d = duel() as unknown as { rounds: Record<string, unknown>[]; [k: string]: unknown };
  return {
    ...d,
    rounds: [
      ...d.rounds,
      {
        round: 2,
        firstAttackerId: "me",
        actions: { me: "ATTACK", bob: "ATTACK" },
        uses: [],
        fledIds: [],
        attacks: [
          { attackerId: "me", defenderId: "bob", damageHalf: 12, defenderHpHalf: 11 },
          { attackerId: "bob", defenderId: "me", damageHalf: 4, defenderHpHalf: 30 },
        ],
      },
      {
        round: 3,
        firstAttackerId: "bob",
        actions: { me: "FLEE", bob: "ATTACK" },
        uses: [],
        fledIds: [],
        failedFleeIds: ["me"],
        attacks: [{ attackerId: "bob", defenderId: "me", damageHalf: 6, defenderHpHalf: 24 }],
      },
    ],
    round: 4,
    myAction: "ATTACK",
    uses: [{ playerId: "me", kind: "haste", healedHalf: 0, hpHalf: 24 }],
  } as unknown as BattleState;
};
const duelModal = (over?: Parameters<typeof BattleModal>[0]["over"], battle: BattleState = duel()) => (
  <BattleModal
    myId="me"
    battle={battle}
    where="C1"
    clockOffsetMs={0}
    latencyMs={0}
    onAction={() => {}}
    inventory={{ heal_minor: 2, haste: 1 }}
    onUseItem={() => {}}
    endsAt={match(12.7).endsAt}
    over={over}
    onExit={() => {}}
  />
);

const lobby = (startsAt: number | null) => ({ queued: 7, minPlayers: 10, maxPlayers: 20, startsAt, serverNow: now });
const placements = [
  { playerId: "bob", username: "Bob", place: 1 },
  { playerId: "me", username: "Chris the Destroyer", place: 2 },
  { playerId: "ann", username: "Ann", place: 3 },
];

const SAMPLES: Record<string, { about: string; render: () => ReactElement }> = {
  "sign-in": {
    about: "The sign-in screen (Google's button is not drawn: it loads from Google)",
    render: () => <SignInScreen clientId="sample" onCredential={async () => {}} onError={() => {}} />,
  },
  "stat-choice": {
    about: "Choosing a build before the first queue",
    render: () => <StatChoiceScreen onChoose={async () => {}} onSignOut={() => {}} />,
  },
  "stat-change": {
    about: "Changing the build and the name from the lobby",
    render: () => (
      <StatChoiceScreen
        onChoose={async () => {}}
        onSignOut={() => {}}
        onCancel={() => {}}
        current={{ attack: 5, defense: 3, stamina: 4 }}
        username="Chris the Destroyer"
        onRename={async () => {}}
        notice="You were dropped from the queue. Join again when you are ready."
      />
    ),
  },
  lobby: {
    about: "Waiting in the lobby; the match has a start time",
    render: () => (
      <LobbyScreen
        lobby={lobby(now + 24_000)}
        receivedAt={now}
        onSignOut={() => {}}
        build={{ attack: 5, defense: 3, stamina: 4 }}
        onChangeBuild={() => {}}
        onAddBots={async () => {}}
        onLeave={async () => {}}
      />
    ),
  },
  "lobby-admin": {
    about: "The lobby for an admin: Fill with bots beside Sign out",
    render: () => (
      <LobbyScreen
        lobby={{ ...lobby(null), canAddBots: true }}
        receivedAt={now}
        onSignOut={() => {}}
        build={{ attack: 5, defense: 3, stamina: 4 }}
        onChangeBuild={() => {}}
        onAddBots={async () => {}}
        onLeave={async () => {}}
      />
    ),
  },
  "lobby-waiting": {
    about: "Waiting in the lobby for enough players",
    render: () => (
      <LobbyScreen
        lobby={lobby(null)}
        receivedAt={now}
        onSignOut={() => {}}
        build={null}
        onChangeBuild={() => {}}
        onAddBots={async () => {}}
        onLeave={async () => {}}
      />
    ),
  },
  "end-won": {
    about: "The end screen for the winner",
    render: () => (
      <MatchEndScreen
        myId="bob"
        results={{ matchId: "m1", winnerId: "bob", endedBy: "last_standing", placements }}
        eliminated={null}
        onBack={async () => {}}
      />
    ),
  },
  "end-eliminated": {
    about: "The end screen for a player who lost their duel",
    render: () => (
      <MatchEndScreen myId="me" results={null} eliminated={{ place: 7, playersTotal: 10 }} onBack={async () => {}} />
    ),
  },
  "end-time": {
    about: "The end screen when time ran out",
    render: () => (
      <MatchEndScreen
        myId="me"
        results={{
          matchId: "m1",
          winnerId: null,
          endedBy: "time_limit",
          placements: placements.map((p) => ({ ...p, place: 1 })),
        }}
        eliminated={null}
        onBack={async () => {}}
      />
    ),
  },
  "duel-lost": {
    about: "The result after a duel the player lost",
    render: () =>
      matchScreen(self(), {
        over: (
          <BattleResultModal
            myId="me"
            result={{
              outcome: "defeat",
              loserId: "me",
              fledIds: [],
              participantIds: ["me", "bob"],
              opponentName: "Bob",
              log: "Bob hit Chris the Destroyer for 4 and won.",
            }}
            onClose={() => {}}
          />
        ),
      }),
  },
  "duel-fled": {
    about: "The result after the opponent fled",
    render: () =>
      matchScreen(self(), {
        over: (
          <BattleResultModal
            myId="me"
            result={{
              outcome: "fled",
              loserId: null,
              fledIds: ["bob"],
              participantIds: ["me", "bob"],
              opponentName: "Bob",
              log: "Bob fled.",
            }}
            onClose={() => {}}
          />
        ),
      }),
  },
  "join-error": {
    about: "A failed sign-in or join, with a session",
    render: () => (
      <JoinErrorScreen message="The match is full. Try again." signedIn={true} onRetry={() => {}} onLeave={() => {}} />
    ),
  },
  update: {
    about: "The page is older than the server (the Reload button)",
    render: () => <UpdateRequired serverBuildId="abc1234" onReload={() => {}} storage={null} />,
  },
  error: {
    about: "The error screen the boundary shows",
    render: () => (
      <ErrorPanel
        title="Something went wrong"
        message="The game hit an unexpected error. Reloading the page usually fixes it."
        detail={"Error: sample\n    at render (App.tsx:1:1)"}
      />
    ),
  },
  match: { about: "In a building, mid-match, with gear, items and kills", render: () => matchScreen(self()) },
  "match-kills": {
    about: "More kills than the feed has room for",
    render: () => matchScreen(self(), { kills: manyKills }),
  },
  "match-81": {
    about: "A 9 x 9 map of 81 buildings",
    render: () =>
      matchScreen(self({ buildingId: 40 }), {
        map: buildingMapOfSize(81),
        trips: [{ playerId: "bob", username: "Bob", from: 10, to: 11, departedAt: now - 2000, arrivesAt: now + 3000 }],
      }),
  },
  "match-duels": {
    about: "Two buildings with a duel running (red, flashing), and the notice that leaving one cost time",
    render: () =>
      matchScreen(self(), {
        duelBuildings: [0, 5],
        over: <TravelDelayNotice ms={3000} onClose={() => {}} />,
      }),
  },
  "match-rockets": {
    about: "Aiming a rocket (buildings in range ringed) while another rocket is in the air",
    render: () =>
      matchScreen(self({ inventory: { rocket: 2, heal_minor: 1 } }), {
        aiming: true,
        rockets: [{ id: "r1", shooterName: "Bob", from: 0, to: 4, firedAt: now - 300_000, strikesAt: now + 300_000 }],
      }),
  },
  "match-low": {
    about: "Low health, no items, under two minutes left",
    render: () => matchScreen(self({ hpHalf: 9, weaponBonus: 0, armorBonus: 0, inventory: {} }), { minutesLeft: 1.5 }),
  },
  "match-travel": {
    about: "Travelling between buildings",
    render: () =>
      matchScreen(
        self({
          buildingId: null,
          trip: {
            playerId: "me",
            username: "Chris the Destroyer",
            from: 14,
            to: 16,
            departedAt: now - 3000,
            arrivesAt: now + 7000,
          },
        }),
      ),
  },
  "match-other-tab": {
    about: "Another tab took the match over",
    render: () => matchScreen(self(), { connected: false, superseded: true }),
  },
  found: {
    about: "The popup of what the player found on arriving",
    render: () =>
      matchScreen(self(), {
        over: (
          <FoundPopup
            items={[
              { kind: "weapon", bonus: 1 },
              { kind: "heal_minor", bonus: 0 },
            ]}
            onExit={() => {}}
          />
        ),
      }),
  },
  rules: {
    about: "The rules, from the ? button",
    render: () => matchScreen(self(), { over: <RulesDialog onClose={() => {}} /> }),
  },
  "duel-late": {
    about: "Round 4 after a failed flee (Flee says 100%), with Haste used so Attack is locked in",
    render: () => matchScreen(self(), { over: duelModal(undefined, lateDuel()) }),
  },
  "duel-rocket": {
    about: "The result for a fighter killed by a rocket",
    render: () =>
      matchScreen(self(), {
        over: (
          <BattleResultModal
            myId="me"
            result={{
              outcome: "rocket",
              loserId: "me",
              fledIds: [],
              participantIds: ["me", "bob"],
              opponentName: "Bob",
              log: "Ann killed Chris the Destroyer with a rocket.",
            }}
            onClose={() => {}}
          />
        ),
      }),
  },
  duel: { about: "A duel in progress", render: () => matchScreen(self(), { over: duelModal() }) },
  "duel-won": {
    about: "The duel screen after a win, with the loot and Exit",
    render: () =>
      matchScreen(self(), {
        over: duelModal({
          loserId: "bob",
          opponentName: "Bob",
          log: "",
          loot: [
            { source: "building", items: [{ kind: "armor", bonus: 2 }] },
            {
              source: "defeated",
              items: [
                { kind: "haste", bonus: 0 },
                { kind: "weapon", bonus: 1 },
              ],
            },
          ],
        }),
      }),
  },
};

const args = process.argv.slice(2);
if (args.includes("--list")) {
  for (const [name, s] of Object.entries(SAMPLES)) console.log(`${name.padEnd(16)} ${s.about}`);
  process.exit(0);
}
const unknown = args.filter((a) => !(a in SAMPLES));
if (unknown.length > 0) {
  console.error(`Unknown sample(s): ${unknown.join(", ")}. Run with --list to see them.`);
  process.exit(1);
}
const names = args.length > 0 ? args : Object.keys(SAMPLES);

const build = Bun.spawnSync(["bun", "x", "vite", "build", "--logLevel", "error"], {
  cwd: CLIENT,
  stdout: "inherit",
  stderr: "inherit",
});
if (build.exitCode !== 0) process.exit(build.exitCode ?? 1);
const css = [...new Bun.Glob("*.css").scanSync({ cwd: join(CLIENT, "dist/assets") })][0];
if (!css) throw new Error("vite build made no CSS file");

mkdirSync(OUT, { recursive: true });
// Playwright is not a dependency of this repository; the string keeps the type checker from looking for it.
const { chromium } = await import("playwright" as string);
const browser = await chromium.launch();
for (const name of names) {
  const body = renderToStaticMarkup(SAMPLES[name].render());
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="file://${join(CLIENT, "dist/assets", css)}"></head><body class="bg-slate-950 text-white">${body}</body></html>`;
  const html = join(OUT, `${name}.html`);
  await Bun.write(html, page);
  for (const [size, width, height] of [
    ["desktop", 1280, 900],
    ["phone", 390, 844],
  ] as const) {
    const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await tab.goto(`file://${html}`);
    await tab.screenshot({ path: join(OUT, `${name}-${size}.png`) });
    await tab.close();
  }
  console.log(`${name}: .screens/${name}-desktop.png, .screens/${name}-phone.png`);
}
await browser.close();
