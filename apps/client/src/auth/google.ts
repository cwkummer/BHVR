/**
 * Google Identity Services (GIS) for the sign-in screen and for silent renewal of an expired session: the script
 * loader, the types of the parts of `window.google` the app uses, and the credential request without a sign-in screen.
 */

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: {
            client_id: string;
            callback: (response: { credential?: string }) => void;
            auto_select?: boolean;
            cancel_on_tap_outside?: boolean;
          }) => void;
          prompt: (
            onMoment?: (n: {
              isNotDisplayed: () => boolean;
              isSkippedMoment: () => boolean;
              isDismissedMoment: () => boolean;
              getDismissedReason: () => string;
            }) => void,
          ) => void;
          cancel: () => void;
          renderButton: (
            parent: HTMLElement,
            options: { theme?: "outline" | "filled_blue" | "filled_black"; size?: "large" | "medium" | "small" },
          ) => void;
        };
      };
    };
  }
}

/** The public Google OAuth client ID, injected at build time by Vite (undefined when the build has none). */
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined;

const GSI_SCRIPT_ID = "google-gsi-script";
// How long to wait for Google to hand back a credential without any user interaction.
const SILENT_REAUTH_TIMEOUT_MS = 8000;

/** Loads Google Identity Services once; resolves when `window.google.accounts.id` is usable. */
export function loadGsi(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(GSI_SCRIPT_ID) as HTMLScriptElement | null;
    const script = existing ?? document.createElement("script");
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error("Could not load Google sign-in")), { once: true });
    if (!existing) {
      script.id = GSI_SCRIPT_ID;
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });
}

/**
 * Asks Google for a credential without showing a sign-in screen (One Tap with auto-select, which
 * succeeds when the player is still signed in to Google and previously approved this app).
 * Resolves to null if Google shows nothing, the player dismisses it, or it takes too long. A dismissal because the
 * credential was returned is not one: that moment can be reported around the callback, in either order.
 */
export function requestSilentGoogleCredential(clientId: string | undefined = GOOGLE_CLIENT_ID): Promise<string | null> {
  return new Promise((resolve) => {
    const gsi = window.google?.accounts?.id;
    if (!gsi || !clientId) {
      resolve(null);
      return;
    }
    const timer = window.setTimeout(() => {
      gsi.cancel();
      resolve(null);
    }, SILENT_REAUTH_TIMEOUT_MS);
    const finish = (credential: string | null) => {
      window.clearTimeout(timer);
      resolve(credential);
    };
    gsi.initialize({
      client_id: clientId,
      auto_select: true,
      cancel_on_tap_outside: false,
      callback: (resp) => finish(resp.credential ?? null),
    });
    gsi.prompt((moment) => {
      const dismissedWithoutCredential =
        moment.isDismissedMoment() && moment.getDismissedReason() !== "credential_returned";
      if (moment.isNotDisplayed() || moment.isSkippedMoment() || dismissedWithoutCredential) finish(null);
    });
  });
}
