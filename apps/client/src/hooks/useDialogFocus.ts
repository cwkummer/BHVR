/**
 * For a dialog with one button that closes it: moves focus to that button when the dialog opens (so Enter or Space
 * dismisses it) and calls `onClose` on Escape. Put the returned ref on the button.
 */
import { useEffect, useRef } from "react";

export function useDialogFocus(onClose: () => void) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    buttonRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return buttonRef;
}
