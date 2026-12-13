/**
 * Vite client environment type declarations.
 * Augments ImportMetaEnv so TypeScript recognizes Vite-specific environment variables
 * such as import.meta.env.VITE_GOOGLE_CLIENT_ID and asset module imports.
 */
/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The id of this build, set by the deploy scripts (`scripts/build-id.sh`); unset in development. */
  readonly VITE_BUILD_ID?: string;
}
