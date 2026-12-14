/**
 * The sign-in screen: Google's button, drawn into this screen each time it is shown (it must be drawn here, not by the
 * app shell, because the shell shows other screens in between, such as the error screen after a session expired, and a
 * button drawn while none of this screen was on the page would be missing when the player comes back to it).
 */
import { useEffect, useRef } from "react";
import { loadGsi } from "../auth/google";

type Props = {
  /** The public Google OAuth client id; undefined when the build has none. */
  clientId: string | undefined;
  /** Exchanges the Google credential for a session; rejects with a readable message. */
  onCredential: (idToken: string) => Promise<void>;
  /** Reports a failure to load Google's script, a missing credential or a refused sign-in. */
  onError: (message: string) => void;
};

export function SignInScreen({ clientId, onCredential, onError }: Props) {
  const buttonRef = useRef<HTMLDivElement | null>(null);
  // The latest callbacks, so the button's callback (registered once with Google) never calls an outdated one.
  const handlers = useRef({ onCredential, onError });
  handlers.current = { onCredential, onError };

  useEffect(() => {
    if (!clientId) return;
    let cancelled = false;
    loadGsi()
      .then(() => {
        const gsi = window.google?.accounts?.id;
        if (cancelled || !buttonRef.current || !gsi) return;
        buttonRef.current.innerHTML = "";
        gsi.initialize({
          client_id: clientId,
          callback: (resp) => {
            if (!resp.credential) {
              handlers.current.onError("Missing Google credential");
              return;
            }
            handlers.current.onCredential(resp.credential).catch((err: Error) => handlers.current.onError(err.message));
          },
        });
        gsi.renderButton(buttonRef.current, { theme: "filled_blue", size: "large" });
      })
      .catch((err: Error) => {
        if (!cancelled) handlers.current.onError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [clientId]);

  return (
    <main className="w-full h-screen bg-slate-950 text-white flex flex-col items-center justify-center gap-4">
      <h1 className="text-2xl font-bold text-amber-400">BHVR Edge RPG</h1>
      <p className="text-sm text-slate-300">Sign in with your Google account to enter the world.</p>
      {clientId ? <div ref={buttonRef} /> : <div className="text-rose-400 text-sm">Missing VITE_GOOGLE_CLIENT_ID</div>}
    </main>
  );
}
