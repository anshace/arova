"use client";

import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { wrapDialogTab } from "@/lib/dialog-focus";

const focusSelector = 'button, a[href], input, select, textarea, [tabindex], [contenteditable="true"]';
const focusable = (element: HTMLElement) => element.tabIndex >= 0
  && !element.matches(':disabled, input[type="hidden"]')
  && !element.closest('[hidden], [inert], [aria-hidden="true"]')
  && element.ownerDocument.defaultView?.getComputedStyle(element).visibility !== "hidden"
  && element.ownerDocument.defaultView?.getComputedStyle(element).display !== "none";

type Props = {
  role?: "dialog" | "alertdialog";
  labelledBy: string;
  describedBy?: string;
  onDismiss: () => void;
  style?: CSSProperties;
  children: ReactNode;
};

/** A topmost overlay that makes the rest of the workbench inert until it closes.
 * Mark the least risky control with data-dialog-initial-focus for initial keyboard focus. */
export function AccessibleDialog({ role = "dialog", labelledBy, describedBy, onDismiss, style, children }: Props) {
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
    const changed = new Set<Element>();
    const hideBackground = () => {
      for (const sibling of Array.from(parent?.children ?? [])) {
        if (sibling === scrim || sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        changed.add(sibling);
      }
    };
    const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(focusSelector)).filter(focusable);
    const focusSafe = () => {
      const targets = controls();
      (targets.find(el => el.hasAttribute("data-dialog-initial-focus")) ?? targets[0] ?? dialog).focus({ preventScroll: true });
    };
    hideBackground();
    // A background toast or other board update may add a new sibling while confirmation is open.
    const observer = new MutationObserver(hideBackground);
    if (parent) observer.observe(parent, { childList: true });
    focusSafe();

    const onKey = (event: KeyboardEvent) => {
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
      if (event.target instanceof Node && !dialog.contains(event.target)) focusSafe();
    };
    doc.addEventListener("keydown", onKey, true);
    doc.addEventListener("focusin", keepFocus, true);
    return () => {
      observer.disconnect();
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("focusin", keepFocus, true);
      for (const element of changed) element.removeAttribute("inert");
      // Restore the real trigger, including one in an underlying settings overlay.
      // A deleted/disabled trigger cannot be focused, so use the current section instead.
      if (previous && previous.isConnected && focusable(previous)) previous.focus({ preventScroll: true });
      else parent?.querySelector<HTMLElement>('nav button[aria-current="page"]')?.focus({ preventScroll: true });
    };
  }, []);

  return <div ref={scrimRef} className="scrim" onMouseDown={event => { if (event.target === event.currentTarget) onDismiss(); }}>
    <div ref={dialogRef} role={role} aria-modal="true" aria-labelledby={labelledBy} aria-describedby={describedBy}
      tabIndex={-1} className="dialog" style={style}>{children}</div>
  </div>;
}
