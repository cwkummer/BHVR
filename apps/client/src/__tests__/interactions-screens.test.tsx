/**
 * Interaction tests (happy-dom, React `act`) for the other screens' buttons and effects: leaving the queue, going back
 * to the lobby, dismissing a duel result, the error screens, the build notice and the lobby poll.
 */

import { describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BattleResultModal } from "../components/BattleResultModal";
import { ErrorPanel } from "../components/ErrorPanel";
import { JoinErrorScreen } from "../components/JoinErrorScreen";
import { LobbyScreen } from "../components/LobbyScreen";
import { MatchEndScreen } from "../components/MatchEndScreen";
import { StatChoiceScreen } from "../components/StatChoiceScreen";
import { useLobbyPoll } from "../hooks/useLobbyPoll";
import { alertText, button, click, deferred, installDom, mount, roots } from "./dom-support";

installDom();

describe("BattleResultModal", () => {
  const result = {
    outcome: "defeat" as const,
    loserId: "bob",
    fledIds: [],
    participantIds: ["me", "bob"] as [string, string],
    opponentName: "Bob" as string | null,
    log: "Bob falls",
  };

  test("shows the outcome from the viewer's side with the opponent's name and log", async () => {
    const host = await mount(<BattleResultModal myId="me" result={result} onClose={() => {}} />);
    expect(host.textContent).toContain("Victory!");
    expect(host.textContent).toContain("You beat Bob.");
    expect(host.textContent).toContain("> Bob falls");
  });

  test("falls back to a generic name when the opponent's name is not known", async () => {
    const host = await mount(
      <BattleResultModal myId="me" result={{ ...result, opponentName: null }} onClose={() => {}} />,
    );
    expect(host.textContent).toContain("You beat your opponent.");
  });

  test("Continue and Escape both dismiss it, and focus starts on the button", async () => {
    let closed = 0;
    const host = await mount(<BattleResultModal myId="me" result={result} onClose={() => closed++} />);
    expect(document.activeElement).toBe(button(host, "Continue"));
    await click(button(host, "Continue"));
    expect(closed).toBe(1);
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(closed).toBe(2);
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })));
    expect(closed).toBe(2);
  });
});

describe("LobbyScreen", () => {
  const lobby = { queued: 2, minPlayers: 2, maxPlayers: 20, startsAt: null, serverNow: 0 };
  const props = {
    lobby,
    receivedAt: Date.now(),
    build: null,
    onSignOut: () => {},
    onChangeBuild: () => {},
    onAddBots: async () => {},
  };

  test("Leave queue calls back; a failure shows its message and re-enables the buttons", async () => {
    let calls = 0;
    const host = await mount(
      <LobbyScreen
        {...props}
        onLeave={async () => {
          calls++;
          throw new Error("Could not reach the server");
        }}
      />,
    );
    await click(button(host, "Leave queue"));
    expect(calls).toBe(1);
    expect(alertText(host)).toBe("Could not reach the server");
    expect(button(host, "Leave queue").disabled).toBe(false);
  });

  test("while leaving, the buttons are disabled and repeat clicks are ignored", async () => {
    const d = deferred();
    let calls = 0;
    const host = await mount(<LobbyScreen {...props} onLeave={() => (calls++, d.promise)} />);
    await click(button(host, "Leave queue"));
    expect(button(host, "Leaving...").disabled).toBe(true);
    expect(button(host, "Change build").disabled).toBe(true);
    await click(button(host, "Leaving..."));
    expect(calls).toBe(1);
    await act(async () => d.resolve());
  });

  test("Change build and Sign out call back", async () => {
    let change = 0;
    let out = 0;
    const host = await mount(
      <LobbyScreen {...props} onChangeBuild={() => change++} onSignOut={() => out++} onLeave={async () => {}} />,
    );
    await click(button(host, "Change build"));
    await click(button(host, "Sign out"));
    expect([change, out]).toEqual([1, 1]);
  });

  test("the countdown ticks down while the screen is open", async () => {
    const realNow = Date.now;
    let t = 1_000_000;
    Date.now = () => t;
    try {
      const host = await mount(
        <LobbyScreen
          {...props}
          lobby={{ ...lobby, startsAt: 1_010_000, serverNow: 1_000_000 }}
          receivedAt={t}
          onLeave={async () => {}}
        />,
      );
      expect(host.textContent).toContain("Game starts in 10s");
      t += 4_000;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 300));
      });
      expect(host.textContent).toContain("Game starts in 6s");
    } finally {
      Date.now = realNow;
    }
  });
});

describe("MatchEndScreen", () => {
  test("Back to lobby calls back, shows a busy label, and a failure shows its message", async () => {
    const d = deferred();
    let calls = 0;
    const host = await mount(
      <MatchEndScreen myId="me" results={null} eliminated={null} onBack={() => (calls++, d.promise)} />,
    );
    await click(button(host, "Back to lobby"));
    expect(button(host, "Leaving...").disabled).toBe(true);
    await act(async () => d.reject(new Error("Match is gone")));
    expect(alertText(host)).toBe("Match is gone");
    expect(button(host, "Back to lobby").disabled).toBe(false);
    expect(calls).toBe(1);
  });

  test("a non-Error rejection uses the default message", async () => {
    const host = await mount(
      <MatchEndScreen myId="me" results={null} eliminated={null} onBack={() => Promise.reject("boom")} />,
    );
    await click(button(host, "Back to lobby"));
    expect(alertText(host)).toBe("Could not leave the match");
  });
});

describe("ErrorPanel buttons", () => {
  test("Try again calls back and Reload page reloads the page", async () => {
    let retried = 0;
    let reloaded = 0;
    const loc = window.location as unknown as { reload: () => void };
    const saved = loc.reload;
    loc.reload = () => void reloaded++;
    try {
      const host = await mount(<ErrorPanel title="Oops" message="Broke" onRetry={() => retried++} />);
      await click(button(host, "Try again"));
      await click(button(host, "Reload page"));
      expect([retried, reloaded]).toEqual([1, 1]);
    } finally {
      loc.reload = saved;
    }
  });
});

describe("JoinErrorScreen", () => {
  test("with a session it offers Try again and Sign out", async () => {
    let retried = 0;
    let left = 0;
    const host = await mount(
      <JoinErrorScreen message="Failed to join" signedIn onRetry={() => retried++} onLeave={() => left++} />,
    );
    expect(host.textContent).toContain("Something went wrong");
    expect(alertText(host)).toContain("Failed to join");
    expect(host.textContent).not.toMatch(/Matchmaking|World Join|Google Sign-In/);
    await click(button(host, "Try again"));
    await click(button(host, "Sign out"));
    expect([retried, left]).toEqual([1, 1]);
  });

  test("without a session there is nothing to retry, only a way back to sign-in", async () => {
    let left = 0;
    const host = await mount(
      <JoinErrorScreen message="Session expired." signedIn={false} onRetry={() => {}} onLeave={() => left++} />,
    );
    expect(host.textContent).not.toContain("Try again");
    expect(host.textContent).not.toContain("Sign out");
    await click(button(host, "Back to sign-in"));
    expect(left).toBe(1);
  });
});

describe("the build screen's notice and the lobby's warning", () => {
  test("a notice is shown above the builds when given, and not otherwise", async () => {
    const host = await mount(
      <StatChoiceScreen onChoose={async () => {}} onSignOut={() => {}} notice="You were removed from the queue." />,
    );
    expect(host.querySelector('[role="status"]')?.textContent).toBe("You were removed from the queue.");
    document.body.innerHTML = "";
    const plain = await mount(<StatChoiceScreen onChoose={async () => {}} onSignOut={() => {}} />);
    expect(plain.querySelector('[role="status"]')).toBeNull();
  });

  test("only the queue and the start of the countdown are announced to a screen reader, not each second", async () => {
    const at = (secondsToStart: number | null) => (
      <LobbyScreen
        lobby={{
          queued: 2,
          minPlayers: 2,
          maxPlayers: 20,
          startsAt: secondsToStart === null ? null : 1_000_000 + secondsToStart * 1000,
          serverNow: 1_000_000,
        }}
        receivedAt={Date.now()}
        onSignOut={() => {}}
        build={null}
        onChangeBuild={() => {}}
        onAddBots={async () => {}}
        onLeave={async () => {}}
      />
    );
    const announced = (host: HTMLElement) => host.querySelector('[role="status"]')?.textContent;
    const counting = await mount(at(30));
    const before = announced(counting);
    expect(before).toContain("about to start");
    expect(counting.querySelectorAll("[aria-live]")).toHaveLength(1);
    expect(before).not.toMatch(/\d+s/);
    const later = await mount(at(29));
    expect(announced(later)).toBe(before);
  });

  test("the lobby tells players to keep the tab open and visible", async () => {
    const lobby = { queued: 1, minPlayers: 2, maxPlayers: 8, startsAt: null, serverNow: Date.now() };
    const host = await mount(
      <LobbyScreen
        lobby={lobby}
        receivedAt={Date.now()}
        onSignOut={() => {}}
        build={null}
        onChangeBuild={() => {}}
        onAddBots={async () => {}}
        onLeave={async () => {}}
      />,
    );
    expect(host.textContent).toContain("Keep this tab open and visible");
  });
});

describe("useLobbyPoll", () => {
  const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
  const setVisibility = (state: "visible" | "hidden") => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new window.Event("visibilitychange"));
  };
  function Harness(props: { enabled: boolean; resetKey: number; poll: () => void }) {
    useLobbyPoll(props.enabled, props.resetKey, 40, props.poll);
    return null;
  }
  const render = async (props: { enabled: boolean; resetKey: number; poll: () => void }) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () => root.render(<Harness {...props} />));
    return (next: Partial<{ enabled: boolean; resetKey: number }>) =>
      act(async () => root.render(<Harness {...props} {...next} />));
  };

  test("polls once after the interval, again after each reset, and never while disabled", async () => {
    let polls = 0;
    const poll = () => void polls++;
    const rerender = await render({ enabled: true, resetKey: 0, poll });
    await wait(15);
    expect(polls).toBe(0);
    await wait(60);
    expect(polls).toBe(1);
    await wait(60);
    expect(polls).toBe(1); // one poll per reset: the parent resets when the answer arrives
    await rerender({ resetKey: 1 });
    await wait(80);
    expect(polls).toBe(2);
    await rerender({ enabled: false, resetKey: 2 });
    await wait(80);
    expect(polls).toBe(2);
  });

  test("a tab that becomes visible is polled at once, without a second poll from the timer", async () => {
    let polls = 0;
    await render({ enabled: true, resetKey: 0, poll: () => void polls++ });
    await act(async () => setVisibility("hidden"));
    expect(polls).toBe(0);
    await act(async () => setVisibility("visible"));
    expect(polls).toBe(1);
    await wait(80);
    expect(polls).toBe(1);
  });

  test("nothing listens for visibility while disabled or after unmounting", async () => {
    let polls = 0;
    const rerender = await render({ enabled: false, resetKey: 0, poll: () => void polls++ });
    await act(async () => setVisibility("visible"));
    expect(polls).toBe(0);
    await rerender({ enabled: true });
    for (const r of roots) await act(async () => r.unmount());
    roots.length = 0;
    await act(async () => setVisibility("visible"));
    expect(polls).toBe(0);
  });
});
