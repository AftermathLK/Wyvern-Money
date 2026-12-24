"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * Where the keyboard goes when a dialog closes. Most dialogs are opened by a page's state, not by a trigger Radix knows, and it
 * then leaves the focus on the page's top: every close would mean walking through the header and the menu again.
 */
let last: HTMLElement | null = null;
/** Menus, pickers and lists are gone once something is chosen in them: what opened them is what counts. */
const passing = (t: EventTarget | null) => t instanceof Element && !!t.closest("[data-radix-popper-content-wrapper]");
if (typeof document !== "undefined") {
  // A menu's button isn't focused by the click that opens it. A click on nothing in particular leaves nowhere to go back to.
  const button = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])") : null);
  document.addEventListener("pointerdown", (e) => void (passing(e.target) || (last = button(e.target))), true);
  document.addEventListener("focusin", (e) => void (passing(e.target) || (last = e.target as HTMLElement)), true);
}

/** Inside a dialog's content: notes what had the focus before the dialog took it. */
export function RememberFocus({ intoRef }: { intoRef: RefObject<HTMLElement | null> }) {
  const [before] = useState(() => last);
  useLayoutEffect(() => {
    intoRef.current = before;
  }, [before, intoRef]);
  return null;
}

/** For a dialog's `onCloseAutoFocus`: back to where it was, or to the page's content when that is gone. */
export function returnFocus(e: Event, to: HTMLElement | null) {
  if (e.defaultPrevented || !to) return;
  const el = to.isConnected ? to : document.getElementById("content");
  if (!el) return;
  e.preventDefault();
  el.focus({ preventScroll: true });
}
