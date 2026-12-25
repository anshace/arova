import { test } from "node:test";
import assert from "node:assert/strict";
import { decideWorkspaceAccess } from "./workspace-access-policy.ts";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";

test("a missing, expired or revoked session never falls back to the demo cookie when sign-in is required", () => {
  for (const mode of ["read", "write"] as const) {
    for (const cookie of [undefined, A]) {
      const access = decideWorkspaceAccess(null, cookie, true, mode);
      assert.equal(access.ok, false);
      if (!access.ok) assert.equal(access.status, 401);
    }
  }
});

test("demo mode remains available only with a valid workspace cookie", () => {
  for (const mode of ["read", "write"] as const) {
    assert.deepEqual(decideWorkspaceAccess(null, A, false, mode), { ok: true, workspaceId: A });
    for (const cookie of [undefined, "bad-id", "../../other-workspace"]) {
      const access = decideWorkspaceAccess(null, cookie, false, mode);
      assert.equal(access.ok, false);
      if (!access.ok) assert.equal(access.status, 401);
    }
  }
});

test("a live session always selects its own workspace and ignores another workspace's cookie", () => {
  for (const required of [false, true]) {
    for (const mode of ["read", "write"] as const) {
      assert.deepEqual(decideWorkspaceAccess({ workspaceId: A, role: "operator" }, B, required, mode), { ok: true, workspaceId: A });
    }
  }
  assert.equal(decideWorkspaceAccess({ workspaceId: "../../other-workspace", role: "owner" }, B, false, "read").ok, false);
});

test("viewers may read but never write, even if a demo cookie is present", () => {
  assert.deepEqual(decideWorkspaceAccess({ workspaceId: A, role: "viewer" }, B, true, "read"), { ok: true, workspaceId: A });
  for (const required of [false, true]) {
    const access = decideWorkspaceAccess({ workspaceId: A, role: "viewer" }, B, required, "write");
    assert.equal(access.ok, false);
    if (!access.ok) assert.equal(access.status, 403);
  }
});

test("owners, operators and legacy members may read and write; unrecognized roles are refused", () => {
  for (const mode of ["read", "write"] as const) {
    for (const role of ["owner", "operator", "member"]) {
      assert.deepEqual(decideWorkspaceAccess({ workspaceId: A, role }, undefined, true, mode), { ok: true, workspaceId: A });
    }
    const access = decideWorkspaceAccess({ workspaceId: A, role: "unknown" }, B, false, mode);
    assert.equal(access.ok, false);
    if (!access.ok) assert.equal(access.status, 403);
  }
});
