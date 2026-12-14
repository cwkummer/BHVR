/**
 * For a dialog with one button that closes it: moves focus to that button when the dialog opens (so Enter or Space
 * dismisses it), keeps Tab on it while the dialog is open, calls `onClose` on Escape, and gives focus back to what had it
 * before when the dialog goes away. Put the returned ref on the button.
 *
 * Only opening and closing the dialog moves focus: a new `onClose` function (an inline one changes on every render of the
 * parent) does not.
 */
import { useEffect, useRef } from "react";

export function useDialogFocus(onClose: () => void) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    buttonRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
      else if (e.key === "Tab") {
        e.preventDefault();
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before?.isConnected) before.focus?.();
    };
  }, []);
  return buttonRef;
}
