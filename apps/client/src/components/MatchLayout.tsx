/**
 * The match screen's frame: the panel and the map side by side on a desktop, stacked on a narrow screen, with the
 * duel and the popups drawn over them. Shared by `App` and the screenshot script so they cannot drift apart.
 */
import type { ReactNode } from "react";

export function MatchLayout({ children }: { children: ReactNode }) {
  return (
    <main className="w-full h-dvh overflow-y-auto bg-slate-950 text-white select-none p-4 flex flex-col lg:flex-row items-center lg:items-stretch gap-4">
      {children}
    </main>
  );
}
