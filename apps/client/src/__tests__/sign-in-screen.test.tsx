/** `SignInScreen`: the Google button is drawn every time the screen is shown, and failures are reported. */

import { describe, expect, test } from "bun:test";
import { act } from "react";
import { SignInScreen } from "../components/SignInScreen";
import { installDom, mount, roots } from "./dom-support";

installDom();

type Config = { client_id: string; callback: (r: { credential?: string }) => void };
let config: Config | null = null;
let drawn = 0;

/** Puts a fake Google Identity Services on the page, so no script is loaded. */
function fakeGoogle() {
  config = null;
  drawn = 0;
  (window as unknown as Record<string, unknown>).google = {
    accounts: {
      id: {
        initialize: (c: Config) => {
          config = c;
        },
        renderButton: (parent: HTMLElement) => {
          drawn += 1;
          parent.appendChild(document.createElement("button")).textContent = "Sign in with Google";
        },
        prompt: () => {},
        cancel: () => {},
      },
    },
  };
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

describe("SignInScreen", () => {
  test("draws the Google button each time it is shown, not only the first time", async () => {
    fakeGoogle();
    const props = { clientId: "cid", onCredential: async () => {}, onError: () => {} };
    const first = await mount(<SignInScreen {...props} />);
    await settle();
    expect(drawn).toBe(1);
    expect(first.textContent).toContain("Sign in with Google");
    for (const r of roots.splice(0)) await act(async () => r.unmount());
    const second = await mount(<SignInScreen {...props} />);
    await settle();
    expect(drawn).toBe(2);
    expect(second.textContent).toContain("Sign in with Google");
  });

  test("hands the credential on, and reports a failed sign-in or a missing credential", async () => {
    fakeGoogle();
    const got: string[] = [];
    const errors: string[] = [];
    let fail = false;
    await mount(
      <SignInScreen
        clientId="cid"
        onCredential={async (token) => {
          got.push(token);
          if (fail) throw new Error("Google sign-in failed");
        }}
        onError={(m) => errors.push(m)}
      />,
    );
    await settle();
    expect(config?.client_id).toBe("cid");
    config?.callback({ credential: "jwt" });
    await settle();
    expect(got).toEqual(["jwt"]);
    expect(errors).toEqual([]);
    fail = true;
    config?.callback({ credential: "jwt2" });
    await settle();
    expect(errors).toEqual(["Google sign-in failed"]);
    config?.callback({});
    await settle();
    expect(errors).toEqual(["Google sign-in failed", "Missing Google credential"]);
  });

  test("reports a Google script that cannot load, and says so when the client id is missing", async () => {
    (window as unknown as Record<string, unknown>).google = undefined;
    document.head.innerHTML = "";
    const errors: string[] = [];
    await mount(<SignInScreen clientId="cid" onCredential={async () => {}} onError={(m) => errors.push(m)} />);
    document.getElementById("google-gsi-script")?.dispatchEvent(new window.Event("error"));
    await settle();
    expect(errors).toEqual(["Could not load Google sign-in"]);
    for (const r of roots.splice(0)) await act(async () => r.unmount());
    const missing = await mount(<SignInScreen clientId={undefined} onCredential={async () => {}} onError={() => {}} />);
    expect(missing.textContent).toContain("Missing VITE_GOOGLE_CLIENT_ID");
    expect(missing.textContent).toContain("Sign in with your Google account");
  });
});
