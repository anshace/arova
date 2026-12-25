import type { DraftEpoch } from "./composer-drafts";

/** Creation-time credentials are transient display values, not drafts or stored board data.
 * Each opening of an authorized view starts without a reveal. Tickets use object identity so
 * a response from a previous opening (even the same view/account) cannot reopen it. */
export type RevealTicket = { readonly context: string };
export type SecretReveal<Value> = { context: string | null; ticket: RevealTicket | null; value: Value | null };

/** UI preflight only: the server authenticates and authorizes every credential creation. */
export function credentialRevealScope(scope: string | null, requireSignin: boolean, role: string | null): string | null {
  if (!scope) return null;
  return role === null ? (requireSignin ? null : scope) : ["owner", "operator", "member"].includes(role) ? scope : null;
}

export function secretRevealContext(epoch: DraftEpoch, actualScope: string | null, view: string | null): string | null {
  return actualScope && epoch.scope === actualScope && view
    ? JSON.stringify([actualScope, epoch.generation, view]) : null;
}

export const newSecretReveal = <Value>(context: string | null): SecretReveal<Value> => ({ context, ticket: null, value: null });
export const newRevealTicket = (context: string | null): RevealTicket | null => context ? { context } : null;

export function readSecretReveal<Value>(state: SecretReveal<Value>, context: string | null): Value | null {
  return context && state.context === context ? state.value : null;
}

export function beginSecretReveal<Value>(state: SecretReveal<Value>, ticket: RevealTicket): SecretReveal<Value> {
  return state.context === ticket.context ? { ...state, ticket } : state;
}

/** A failed replacement keeps an already-visible value; an obsolete response is discarded. */
export function completeSecretReveal<Value>(state: SecretReveal<Value>, ticket: RevealTicket, value?: Value): SecretReveal<Value> {
  if (state.context !== ticket.context || state.ticket !== ticket) return state;
  return { ...state, ticket: null, value: value === undefined ? state.value : value };
}

export function hideSecretReveal<Value>(state: SecretReveal<Value>, context: string | null): SecretReveal<Value> {
  return context && state.context === context ? newSecretReveal<Value>(context) : state;
}
