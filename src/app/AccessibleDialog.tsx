"use client";

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { wrapDialogTab } from "@/lib/dialog-focus";

const focusSelector = 'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]';
const focusable = (element: HTMLElement) => element.tabIndex >= 0
  && !element.matches(':disabled, input[type="hidden"]')
  && !element.closest('[hidden], [inert], [aria-hidden="true"]')
  && element.getClientRects().length > 0
  && element.ownerDocument.defaultView?.getComputedStyle(element).visibility !== "hidden"
  && element.ownerDocument.defaultView?.getComputedStyle(element).display !== "none";

type Props = {
  role?: "dialog" | "alertdialog";
  labelledBy: string;
  describedBy?: string;
  onDismiss: () => void;
  style?: CSSProperties;
  wide?: boolean;
  children: ReactNode;
};

// Multiple sibling dialogs (e.g. a destructive confirmation opened from settings)
// share one inert ledger. Only the top registered layer is interactive. Attributes
// already present before we took ownership are not removed on cleanup.
type Layers = { stack: HTMLElement[]; held: Set<Element>; observer: MutationObserver };
const parents = new WeakMap<Element, Layers>();
function enterLayer(parent: Element, scrim: HTMLElement) {
  let layers = parents.get(parent);
  const refresh = () => {
    const current = parents.get(parent);
    if (!current) return;
    const top = current.stack.at(-1);
    for (const item of [...current.held]) {
      if (item === top || !top || item.parentElement !== parent) {
        item.removeAttribute("inert");
        current.held.delete(item);
      }
    }
    if (top) for (const sibling of parent.children) {
      if (sibling === top || sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      current.held.add(sibling);
    }
  };
  if (!layers) {
    const observer = new MutationObserver(refresh);
    layers = { stack: [], held: new Set(), observer };
    parents.set(parent, layers); observer.observe(parent, {childList:true});
  }
  layers.stack.push(scrim); refresh();
  return { top: () => layers.stack.at(-1) === scrim, leave() {
    const wasTop = layers.stack.at(-1) === scrim;
    layers.stack = layers.stack.filter(element => element !== scrim); refresh();
    if (!layers.stack.length) { layers.observer.disconnect(); parents.delete(parent); }
    return wasTop;
  }};
}

/** A topmost overlay that makes the rest of the workbench inert until it closes.
 * Mark the least risky control with data-dialog-initial-focus for initial keyboard focus. */
export function AccessibleDialog({ role = "dialog", labelledBy, describedBy, onDismiss, style, wide, children }: Props) {
  const scrimRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  useLayoutEffect(() => { dismissRef.current = onDismiss; }, [onDismiss]);

  useLayoutEffect(() => {
    const scrim = scrimRef.current;
    const dialog = dialogRef.current;
    if (!scrim || !dialog) return;
    const doc = dialog.ownerDocument;
    const previous = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    const parent = scrim.parentElement;
    if (!parent) return;
    const layer = enterLayer(parent, scrim);
    const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(focusSelector)).filter(focusable);
    const focusSafe = () => {
      const targets = controls();
      (targets.find(el => el.hasAttribute("data-dialog-initial-focus")) ?? targets[0] ?? dialog).focus({ preventScroll: true });
    };
    focusSafe();

    const onKey = (event: KeyboardEvent) => {
      if (!layer.top()) return;
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        dismissRef.current();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        // Do not let the Workbench shortcut move focus to a background panel.
        event.preventDefault();
        event.stopPropagation();
      } else if (event.key === "Tab") {
        const targets = controls();
        const activeIndex = targets.findIndex(el => el === doc.activeElement);
        const next = wrapDialogTab(activeIndex, targets.length, event.shiftKey);
        if (next !== null) {
          event.preventDefault();
          event.stopPropagation();
          (targets[next] ?? dialog).focus({ preventScroll: true });
        }
      }
    };
    const keepFocus = (event: FocusEvent) => {
      if (layer.top() && event.target instanceof Node && !dialog.contains(event.target)) focusSafe();
    };
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("focusin", keepFocus, true);
    return () => {
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("focusin", keepFocus, true);
      if (!layer.leave()) return;
      // Restore the real trigger, including one in an underlying settings overlay.
      // A deleted/disabled trigger cannot be focused, so use the current section instead.
      if (previous && previous.isConnected && focusable(previous)) previous.focus({ preventScroll: true });
      else parent?.querySelector<HTMLElement>('nav button[aria-current="page"]')?.focus({ preventScroll: true });
    };
  }, []);

  return <div ref={scrimRef} className="scrim" onMouseDown={event => { if (event.target === event.currentTarget) onDismiss(); }}>
    <div ref={dialogRef} role={role} aria-modal="true" aria-labelledby={labelledBy} aria-describedby={describedBy}
      tabIndex={-1} className={wide ? "dialog wide" : "dialog"} style={style}>{children}</div>
  </div>;
}
