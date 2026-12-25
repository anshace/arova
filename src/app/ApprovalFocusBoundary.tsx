"use client";

import { Component, createRef, type ReactNode } from "react";

type Props = {
  scope: string;
  approvals: ReadonlyArray<{ id: string; status: string; title: string }>;
  children: ReactNode;
};
type Snapshot = { before: HTMLElement; targetId: string; fallbackId?: string; announcement: string } | null;

/** React takes this snapshot before removing a focused decision button. Tracking the
 * previous click or polling activeElement after the commit would steal unrelated focus. */
export class ApprovalFocusBoundary extends Component<Props, object, Snapshot> {
  private announcement = createRef<HTMLSpanElement>();

  getSnapshotBeforeUpdate(previous: Props): Snapshot {
    if (previous.scope !== this.props.scope || previous.approvals === this.props.approvals) return null;
    const before = document.activeElement;
    if (!(before instanceof HTMLButtonElement) || !before.dataset.approvalId || !before.dataset.approvalDestination) return null;
    const id = before.dataset.approvalId;
    const next = this.props.approvals.find(row => row.id === id);
    if (!next || next.status === "PENDING" || !previous.approvals.some(row => row.id === id && row.status === "PENDING")) return null;
    return { before, targetId: before.dataset.approvalDestination, fallbackId: before.dataset.approvalFallback,
      announcement: next.title + ": " + next.status.toLowerCase().replaceAll("_", " ") };
  }

  componentDidUpdate(_previous: Props, _state: object, snapshot: Snapshot) {
    if (!snapshot || snapshot.before.isConnected || document.activeElement !== document.body) return;
    const target = document.getElementById(snapshot.targetId) ??
      (snapshot.fallbackId ? document.getElementById(snapshot.fallbackId) : null);
    if (!target || !target.getClientRects().length) return;
    target.focus();
    if (document.activeElement === target && this.announcement.current) this.announcement.current.textContent = snapshot.announcement;
  }

  render() {
    return <>{this.props.children}<span ref={this.announcement} className="sr-only" role="status" aria-atomic="true" /></>;
  }
}
