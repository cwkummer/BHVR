/**
 * Interaction tests (happy-dom, React `act`) for choosing a build and a name: the name editor, the stat choice screen
 * and its name line. Failures from the parent's callbacks must show as a readable message and leave the buttons usable.
 */

import { describe, expect, test } from "bun:test";
import { act } from "react";
import { NameEditor } from "../components/NameEditor";
import { StatChoiceScreen } from "../components/StatChoiceScreen";
import { alertText, button, click, deferred, installDom, mount, nameInput, pressKey, typeInto } from "./dom-support";

installDom();

describe("NameEditor", () => {
  test("shows the name with a way to change it, and no field until asked", async () => {
    const host = await mount(<NameEditor username="Alice" onRename={async () => {}} />);
    expect(host.textContent).toContain("Playing as Alice");
    expect(nameInput(host)).toBeNull();
    await click(button(host, "Change name"));
    expect(nameInput(host).value).toBe("Alice");
    expect(button(host, "Save name").disabled).toBe(true); // nothing to save yet
  });

  test("saves the typed name, tidied, and closes", async () => {
    const saved: string[] = [];
    const host = await mount(<NameEditor username="Alice" onRename={async (n) => void saved.push(n)} />);
    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "  Sir   Lancelot ");
    expect(button(host, "Save name").disabled).toBe(false);
    await click(button(host, "Save name"));
    expect(saved).toEqual(["Sir Lancelot"]);
    expect(nameInput(host)).toBeNull();
  });

  test("explains a name that breaks the rules as it is typed, and will not save it", async () => {
    const saved: string[] = [];
    const host = await mount(<NameEditor username="Alice" onRename={async (n) => void saved.push(n)} />);
    await click(button(host, "Change name"));
    expect(alertText(host)).toBeNull(); // nothing is wrong with the name as it stands
    await typeInto(nameInput(host), "Hero 🎉");
    expect(alertText(host)).toMatch(/letters, numbers/);
    expect(nameInput(host).getAttribute("aria-invalid")).toBe("true");
    expect(button(host, "Save name").disabled).toBe(true);
    await typeInto(nameInput(host), "ab");
    expect(alertText(host)).toMatch(/at least 3/);
    await typeInto(nameInput(host), "Bob");
    expect(alertText(host)).toBeNull();
    expect(nameInput(host).getAttribute("aria-invalid")).toBe("false");
    expect(saved).toEqual([]);
  });

  test("shows the server's refusal, keeps what was typed, and allows another try", async () => {
    let calls = 0;
    const host = await mount(
      <NameEditor
        username="Alice"
        onRename={async () => {
          if (++calls === 1) throw new Error("That name is already taken.");
        }}
      />,
    );
    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "Bob");
    await click(button(host, "Save name"));
    expect(alertText(host)).toBe("That name is already taken.");
    expect(nameInput(host).value).toBe("Bob");
    await typeInto(nameInput(host), "Bobby"); // typing again clears the old message
    expect(alertText(host)).toBeNull();
    await click(button(host, "Save name"));
    expect(calls).toBe(2);
    expect(nameInput(host)).toBeNull();
  });

  test("a failure that is not an Error still gives a readable message", async () => {
    const host = await mount(
      <NameEditor
        username="Alice"
        onRename={async () => {
          throw "boom";
        }}
      />,
    );
    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "Bob");
    await click(button(host, "Save name"));
    expect(alertText(host)).toBe("Could not change your name");
  });

  test("the button says it is saving, and a second click does nothing while it is", async () => {
    const pending = deferred();
    let calls = 0;
    const host = await mount(
      <NameEditor
        username="Alice"
        onRename={() => {
          calls++;
          return pending.promise;
        }}
      />,
    );
    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "Bob");
    await click(button(host, "Save name"));
    expect(button(host, "Saving...").disabled).toBe(true);
    await pressKey(nameInput(host), "Enter"); // Enter while saving is ignored too
    expect(calls).toBe(1);
    await act(async () => pending.resolve());
    expect(nameInput(host)).toBeNull();
  });

  test("Enter saves, Escape cancels without reaching other handlers, and Cancel goes back to the current name", async () => {
    const saved: string[] = [];
    let reachedWindow = 0;
    window.addEventListener("keydown", () => void reachedWindow++);
    const host = await mount(<NameEditor username="Alice" onRename={async (n) => void saved.push(n)} />);
    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "Bob");
    await pressKey(nameInput(host), "a"); // other keys do nothing special
    expect(saved).toEqual([]);
    await pressKey(nameInput(host), "Escape");
    expect(nameInput(host)).toBeNull();
    expect(host.textContent).toContain("Playing as Alice");
    expect(reachedWindow).toBe(1); // the "a", not the Escape

    await click(button(host, "Change name"));
    expect(nameInput(host).value).toBe("Alice"); // the abandoned draft is gone
    await typeInto(nameInput(host), "Carol");
    await click(button(host, "Cancel"));
    expect(nameInput(host)).toBeNull();

    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "Dave");
    await pressKey(nameInput(host), "Enter");
    expect(saved).toEqual(["Dave"]);
  });

  test("saving the name it already has does nothing", async () => {
    const saved: string[] = [];
    const host = await mount(<NameEditor username="Alice" onRename={async (n) => void saved.push(n)} />);
    await click(button(host, "Change name"));
    await typeInto(nameInput(host), "  Alice ");
    expect(button(host, "Save name").disabled).toBe(true);
    await pressKey(nameInput(host), "Enter");
    expect(saved).toEqual([]);
  });
});

describe("StatChoiceScreen name", () => {
  test("offers the name editor when given a name and a way to save it, and not otherwise", async () => {
    const withName = await mount(
      <StatChoiceScreen onChoose={async () => {}} onSignOut={() => {}} username="Alice" onRename={async () => {}} />,
    );
    expect(withName.textContent).toContain("Playing as Alice");
    document.body.innerHTML = "";
    const without = await mount(<StatChoiceScreen onChoose={async () => {}} onSignOut={() => {}} />);
    expect(without.textContent).not.toContain("Playing as");
  });
});

describe("StatChoiceScreen", () => {
  test("4/4/4 is preselected so Join works right away", async () => {
    const chosen: unknown[] = [];
    const host = await mount(<StatChoiceScreen onChoose={async (b) => void chosen.push(b)} onSignOut={() => {}} />);
    const checked = [...host.querySelectorAll('[role="radio"][aria-checked="true"]')];
    expect(checked).toHaveLength(1);
    expect(checked[0].textContent).toContain("ATK 4 · DEF 4 · STA 4");
    expect(button(host, "Join lobby").disabled).toBe(false);
    await click(button(host, "Join lobby"));
    expect(chosen).toEqual([{ attack: 4, defense: 4, stamina: 4 }]);
  });

  test("picking another build sends that build instead", async () => {
    const chosen: unknown[] = [];
    const host = await mount(<StatChoiceScreen onChoose={async (b) => void chosen.push(b)} onSignOut={() => {}} />);
    const radios = [...host.querySelectorAll('[role="radio"]')] as HTMLElement[];
    const other = radios.find((r) => !r.textContent?.includes("ATK 4 · DEF 4 · STA 4")) as HTMLElement;
    await click(other);
    expect(other.getAttribute("aria-checked")).toBe("true");
    await click(button(host, "Join lobby"));
    const b = chosen[0] as { attack: number; defense: number; stamina: number };
    expect(b).not.toEqual({ attack: 4, defense: 4, stamina: 4 });
    expect(b.attack + b.defense + b.stamina).toBe(12);
  });

  test("shows the server's message when joining fails and allows another try", async () => {
    let calls = 0;
    const host = await mount(
      <StatChoiceScreen
        onChoose={async () => {
          calls++;
          throw new Error("Lobby is full");
        }}
        onSignOut={() => {}}
      />,
    );
    await click([...host.querySelectorAll('[role="radio"]')][0] as HTMLElement);
    await click(button(host, "Join lobby"));
    expect(alertText(host)).toBe("Lobby is full");
    expect(button(host, "Join lobby").disabled).toBe(false);
    await click(button(host, "Join lobby"));
    expect(calls).toBe(2);
  });

  test("while sending, the button is busy and a second click is ignored", async () => {
    const d = deferred();
    let calls = 0;
    const host = await mount(<StatChoiceScreen onChoose={() => (calls++, d.promise)} onSignOut={() => {}} />);
    await click([...host.querySelectorAll('[role="radio"]')][0] as HTMLElement);
    await click(button(host, "Join lobby"));
    expect(button(host, "Joining...").disabled).toBe(true);
    await click(button(host, "Joining..."));
    expect(calls).toBe(1);
    await act(async () => d.resolve());
  });

  test("changing a build preselects the current one and offers Back to lobby", async () => {
    let back = 0;
    const host = await mount(
      <StatChoiceScreen
        onChoose={async () => {}}
        onSignOut={() => {}}
        onCancel={() => back++}
        current={{ attack: 4, defense: 4, stamina: 4 }}
      />,
    );
    const checked = [...host.querySelectorAll('[role="radio"][aria-checked="true"]')];
    expect(checked).toHaveLength(1);
    expect(checked[0].textContent).toContain("ATK 4 · DEF 4 · STA 4");
    expect(button(host, "Save build").disabled).toBe(false);
    await click(button(host, "Back to lobby"));
    expect(back).toBe(1);
  });

  test("Sign out is offered when joining fresh", async () => {
    let out = 0;
    const host = await mount(<StatChoiceScreen onChoose={async () => {}} onSignOut={() => out++} />);
    await click(button(host, "Sign out"));
    expect(out).toBe(1);
  });
});
