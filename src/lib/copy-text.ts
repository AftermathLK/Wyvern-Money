/** Puts text on the clipboard (browser); says whether it worked. On a plain http page browsers offer only the older way. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused: the older way may still do it.
  }
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  // Beside what is focused: a dialog takes the focus back from anything outside it.
  const at = document.activeElement;
  (at?.parentElement ?? document.body).append(box);
  try {
    box.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    box.remove();
    if (at instanceof HTMLElement) at.focus({ preventScroll: true });
  }
}
