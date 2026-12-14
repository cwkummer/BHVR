/**
 * Shared set-up for the component interaction tests (`interactions-*.test.tsx`): a happy-dom window installed for the
 * file, React's `act` environment, animation frames queued for the test to run by hand, and helpers to mount a
 * component, find and click a button and type into an input.
 */
import { afterAll, afterEach, beforeAll } from "bun:test";
import { Window } from "happy-dom";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const GLOBALS = [
  "window",
  "document",
  "KeyboardEvent",
  "IS_REACT_ACT_ENVIRONMENT",
  "requestAnimationFrame",
  "cancelAnimationFrame",
];
// Animation frames are queued here and run by hand.
export const frames: (() => void)[] = [];
// Everything mounted by `mount` (or pushed here by a test), unmounted after each test.
export const roots: Root[] = [];
const saved: Record<string, unknown> = {};

/** Installs the fake browser for one test file and cleans up after each test. Call once, at the top of the file. */
export function installDom(): void {
  beforeAll(() => {
    const win = new Window({ url: "https://game.test/" });
    for (const k of GLOBALS) saved[k] = (globalThis as Record<string, unknown>)[k];
    Object.assign(globalThis, {
      window: win,
      document: win.document,
      KeyboardEvent: win.KeyboardEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
      requestAnimationFrame: (cb: () => void) => frames.push(cb),
      cancelAnimationFrame: () => {},
    });
  });
  afterAll(() => {
    for (const k of GLOBALS) {
      if (saved[k] === undefined) delete (globalThis as Record<string, unknown>)[k];
      else (globalThis as Record<string, unknown>)[k] = saved[k];
    }
  });
  afterEach(async () => {
    for (const r of roots.splice(0)) await act(async () => r.unmount());
    frames.length = 0;
    document.body.innerHTML = "";
  });
}

export async function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(el));
  return host;
}
export const button = (host: HTMLElement, text: string) => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`no button "${text}"`);
  return b as HTMLButtonElement;
};
export const click = (el: HTMLElement) => act(async () => el.click());
export const alertText = (host: HTMLElement) => host.querySelector('[role="alert"]')?.textContent ?? null;
export const deferred = <T = void>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

/** Types into a React-controlled input the way a browser would, so React sees the change. */
export const typeInto = (input: HTMLInputElement, text: string) =>
  act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setValue?.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
export const nameInput = (host: HTMLElement) => host.querySelector("#player-name") as HTMLInputElement;
export const pressKey = (el: HTMLElement, key: string) =>
  act(async () => void el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true })));
