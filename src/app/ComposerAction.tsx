"use client";

import { useLayoutEffect, useRef } from "react";
import { ArrowRight, Square } from "lucide-react";
import { composerFocusHandoff } from "@/lib/composer-focus";

type Props = { running: boolean; disabled: boolean; sendLabel: string; stopLabel: string; stopTitle: string; onStop: () => void };

/** Keep one primary action DOM node throughout a turn. The parent keys it to the exact
 * conversation/session, so focus history is never carried into a different composer. */
export function ComposerAction({ running, disabled, sendLabel, stopLabel, stopTitle, onStop }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  const ownedFocus = useRef(false);
  const submitted = useRef(false);
  const wasRunning = useRef(running);
  const blocked = !running && disabled;

  useLayoutEffect(() => {
    const button = ref.current;
    if (!button) return;
    const doc = button.ownerDocument;
    const release = () => { ownedFocus.current = false; submitted.current = false; };
    const onFocus = (event: FocusEvent) => {
      if (event.target === button) ownedFocus.current = true;
      else if (event.target !== doc.body && event.target !== doc.documentElement) release();
    };
    // Clicking even a non-focusable part of the thread means the reader chose to leave the action.
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.contains(event.target)) release();
    };
    doc.addEventListener("focusin", onFocus, true);
    doc.addEventListener("pointerdown", onPointer, true);
    return () => {
      doc.removeEventListener("focusin", onFocus, true);
      doc.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);

  useLayoutEffect(() => {
    const button = ref.current;
    if (!button) return;
    const doc = button.ownerDocument, focused = doc.activeElement;
    const location = focused === button ? "action" : focused === doc.body || focused === doc.documentElement ? "document" : "other";
    const handoff = composerFocusHandoff({ wasRunning: wasRunning.current, running, submitted: submitted.current, disabled: blocked, ownedFocus: ownedFocus.current, documentFocused: doc.hasFocus(), location });
    if (handoff === "action") button.focus({ preventScroll: true });
    else if (handoff === "composer") {
      button.form?.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)")?.focus({ preventScroll: true });
      ownedFocus.current = false;
      submitted.current = false;
    }
    if (!running && wasRunning.current) submitted.current = false;
    wasRunning.current = running;
  }, [running, blocked]);

  return <button ref={ref} className={running ? "stop-btn" : "send"} type={running ? "button" : "submit"}
    disabled={blocked} aria-label={running ? stopLabel : sendLabel} title={running ? stopTitle : undefined}
    onFocus={() => { ownedFocus.current = true; }}
    onClick={event => {
      if (running) onStop();
      else submitted.current = event.currentTarget.ownerDocument.activeElement === event.currentTarget;
    }}>
    {running ? <><Square size={11} fill="currentColor" aria-hidden="true" />Stop</> : <ArrowRight size={17} aria-hidden="true" />}
  </button>;
}
