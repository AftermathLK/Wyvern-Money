import type { KeyboardEvent } from "react";

const NOT_TYPED_IN = new Set(["file", "checkbox", "radio"]);

/**
 * Enter in a part of a form that has a button of its own (a sale or a cost inside an item's window) presses that button, never the
 * form's: that one would save the rest, close the window and drop what was typed here. Without `press`, Enter does nothing.
 */
export function onEnter(press?: () => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const t = e.target;
    if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing || !(t instanceof HTMLInputElement) || NOT_TYPED_IN.has(t.type)) return;
    e.preventDefault();
    press?.();
  };
}
