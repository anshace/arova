import { test } from "node:test";
import assert from "node:assert/strict";
import { destructivePlan, type DestructiveKind } from "./destructive-action.ts";

test("every destructive confirmation is bound to its exact action and identifier", () => {
  const expected: Record<DestructiveKind, [string, string, string]> = {
    agent: ["deleteAgent", "agentId", "Delete"],
    team: ["deleteTeam", "teamId", "Delete"],
    channel: ["deleteChannel", "channelId", "Delete"],
    channelConnection: ["revokeChannelConnection", "connectionId", "Revoke"],
    routine: ["deleteRoutine", "routineId", "Delete"],
    eval: ["deleteEvalTask", "taskId", "Delete"],
    suite: ["deleteSuite", "suiteId", "Delete"],
    research: ["deleteResearchProject", "projectId", "Delete"],
    sandbox: ["resetSandbox", "agentId", "Reset"],
    goal: ["deleteGoal", "goalId", "Delete"],
    watch: ["deleteWatch", "watchId", "Delete"],
    skill: ["deleteSkill", "skillId", "Delete"],
    credential: ["deleteCredential", "label", "Delete"],
    digest: ["deleteDigest", "digestId", "Delete"],
    inbox: ["deleteInbox", "inboxId", "Delete"],
  };
  const sharedId = "same-fixture-id";
  for (const kind of Object.keys(expected) as DestructiveKind[]) {
    const [action, key, verb] = expected[kind];
    const plan = destructivePlan({ kind, id: sharedId, name: "Fixture" });
    assert.equal(plan.action, action, kind);
    assert.deepEqual(plan.payload, { [key]: sharedId }, kind);
    assert.equal(plan.heading, `${verb} Fixture?`);
    assert.equal(plan.button, verb);
    assert.ok(plan.description.length > 30);
  }
});

test("inbox and Slack connection cannot fall through to agent or ordinary channel deletion", () => {
  const inbox = destructivePlan({ kind: "inbox", id: "fixture", name: "Inbox · Seat" });
  assert.equal(inbox.action, "deleteInbox");
  assert.match(inbox.description, /inbound webhook/);
  assert.match(inbox.description, /agent and its existing conversation remain/);
  const slack = destructivePlan({ kind: "channelConnection", id: "fixture", name: "Slack · Team" });
  assert.equal(slack.action, "revokeChannelConnection");
  assert.equal(slack.button, "Revoke");
  assert.match(slack.description, /does not uninstall the Slack app/);
});

test("confirmation wording distinguishes detached watches and local credentials from permanent provider actions", () => {
  assert.match(destructivePlan({ kind: "goal", id: "A", name: "Target" }).description, /Linked watches are detached/);
  assert.match(destructivePlan({ kind: "credential", id: "A", name: "Token" }).description, /does not revoke the credential with its provider/);
  assert.match(destructivePlan({ kind: "suite", id: "A", name: "Eval" }).description, /suite-run history are removed/);
  assert.equal(destructivePlan({ kind: "sandbox", id: "A", name: "Workspace" }).button, "Reset");
});
