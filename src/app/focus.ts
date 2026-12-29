import { type FocusEvent, type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Hands the focus on when a change takes away what had it: to what `next` finds, else to the heading
 * of the page. The page does not scroll, because the reader may be far from what went. The handlers
 * belong on `part`, which has to stay. Call it in the component whose change takes things away.
 */
export function useKeptFocus(
  part: RefObject<HTMLElement | null>,
  next: () => HTMLElement | null | undefined,
): { onFocus: (event: FocusEvent) => void; onBlur: (event: FocusEvent) => void } {
  const had = useRef<Element>(null);
  useLayoutEffect(() => {
    if (!had.current || had.current.isConnected) return;
    had.current = null;
    if (document.activeElement !== document.body) return;
    (next() ?? part.current?.closest("main")?.querySelector("h1"))?.focus({
      preventScroll: true,
    });
  });
  return {
    onFocus: ({ target }) => {
      had.current = target;
    },
    // React does not report the blur of something that it removes. When the whole tab or window loses
    // the focus, the element is still the active one, and gets the focus back with it.
    onBlur: ({ target }) => {
      if (target !== document.activeElement) had.current = null;
    },
  };
}
