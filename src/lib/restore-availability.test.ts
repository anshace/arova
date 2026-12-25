import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { authenticatedRestoreAvailability } from "./restore-availability.ts";

// Run the actual route with synthetic auth and a deliberately unusable database. No real
// workspace, token, body parsing, filesystem or storage mutation is needed to prove the gate.
const f = { actor: null as { role: string; workspaceId: string; userId: string } | null, authReads: 0, databaseAccess: 0, cookieAccess: 0 };
Object.assign(globalThis, { __arovaRestoreAvailabilityFixture: f });
const stub = (source: string) => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db") return { url: stub('export const db = new Proxy({}, {get(){globalThis.__arovaRestoreAvailabilityFixture.databaseAccess++; throw new Error("restore database access is forbidden in fixture");}});'), shortCircuit: true };
    if (specifier === "@/lib/auth-sessions") return { url: stub("export const readActor = async () => { const fixture=globalThis.__arovaRestoreAvailabilityFixture; fixture.authReads++; return fixture.actor; };"), shortCircuit: true };
    if (specifier === "@/lib/board-core") return { url: stub('export const cookieName = "arova_workspace";'), shortCircuit: true };
    if (specifier === "@/lib/audit") return { url: stub('export const audit = async () => {throw new Error("restore audit must not run");};'), shortCircuit: true };
    if (specifier === "next/headers") return { url: stub('export const cookies = async () => {globalThis.__arovaRestoreAvailabilityFixture.cookieAccess++; throw new Error("restore cookie must not be changed");};'), shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return { url: new URL(specifier.slice(2) + ".ts", new URL("../", import.meta.url)).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

test("unavailable restore never reads the body, writes data, or changes workspace selection", async () => {
  try {
    const { NextRequest } = await import("next/server");
    const { POST } = await import("../app/api/import/route.ts");
    const availability = authenticatedRestoreAvailability();
    assert.equal(availability.available, false);
    const identity = { workspaceId: "40000000-0000-4000-8000-000000000001", userId: "40000000-0000-4000-8000-000000000002" };
    const request = (body: string, origin = "http://localhost") => new NextRequest("http://localhost/api/import", { method: "POST", headers: { "content-type": "application/json", origin }, body });

    // Both malformed and plausible fixture files receive the same readiness response.
    f.actor = { ...identity, role: "owner" };
    for (const body of ["not JSON", JSON.stringify({ kind: "arova-export", version: 1, mode: "full", force: true })]) {
      const req = request(body);
      const response = await POST(req);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, availability.reason);
      assert.equal(req.bodyUsed, false, "gate refuses before parsing the file");
      assert.equal(response.headers.has("set-cookie"), false);
    }
    for (const actor of [null, { ...identity, role: "viewer" }, { ...identity, role: "operator" }]) {
      f.actor = actor;
      const req = request("not JSON");
      assert.equal((await POST(req)).status, 403);
      assert.equal(req.bodyUsed, false);
    }
    f.actor = { ...identity, role: "owner" };
    const authBefore = f.authReads;
    assert.equal((await POST(request("not JSON", "https://other.example.invalid"))).status, 403);
    assert.equal(f.authReads, authBefore, "cross-origin requests refuse before session work");
    assert.equal(f.databaseAccess, 0);
    assert.equal(f.cookieAccess, 0);
  } finally {
    hooks.deregister();
  }
});
