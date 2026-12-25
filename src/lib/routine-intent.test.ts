import { test } from "node:test";
import assert from "node:assert/strict";
import { detectRoutineRequest } from "./routine-intent.ts";
import { nextRunAt } from "./scheduler.ts";

test("explicit schedules preserve the requested day, time and interval", () => {
  const proposals = [
    ["Remind me to send release notes every Friday at 7:15 PM", "Every Friday at 7:15 PM"],
    ["Check the queue every 15 minutes", "Every 15 minutes"],
    ["Please send a status summary daily at 07:05", "Every day at 07:05"],
    ["Every Monday at 6 PM, send me the report.", "Every Monday at 6:00 PM"],
    ["Every Friday at 7:15 PM send me the report", "Every Friday at 7:15 PM"],
    ["Every 15 minutes check the queue", "Every 15 minutes"],
    ["Set up a weekly routine on Wednesday at 9 AM", "Every Wednesday at 9:00 AM"],
    ["Create a routine every day at 18:25", "Every day at 18:25"],
    ["Remind me every morning at 7", "Every day at 7:00 AM"],
    ["Run the status check hourly", "Every hour"],
    ["Check inbox on weekdays at 8:20 a.m.", "Weekdays at 8:20 AM"],
  ];
  for (const [prompt, schedule] of proposals) {
    assert.deepEqual(detectRoutineRequest(prompt), { kind: "proposal", schedule }, prompt);
  }
});

test("normal questions, ordinary reports and negation do not become routine proposals", () => {
  for (const prompt of [
    "Show my weekly schedule",
    "What happened in the scheduled run?",
    "Check my daily usage",
    "Review the weekly report",
    "How can I schedule a routine every Friday?",
    "Do not schedule this every day.",
    "Don't remind me every morning at 8 AM.",
    "Can you not schedule this every Monday?",
    "Check every file in the folder.",
    "Every morning my system starts.",
    "I am busy every Friday at 8:00 PM.",
    "Send a report every day at 8 AM but don't schedule it",
  ]) assert.equal(detectRoutineRequest(prompt), null, prompt);
});

test("ambiguous or unsupported explicit requests ask for clarification instead of assuming a schedule", () => {
  for (const prompt of [
    "Schedule a weekly report",
    "Create a reminder tomorrow at 8 AM",
    "Schedule a report every day at 7:30",
    "Schedule a report every day at 9 PM PST",
    "Schedule a report every day at 9 PM (IST)",
    "Schedule a report every day at 8 AM or PM",
    "Schedule a report every day at 8 AM until Friday",
    "Check the queue every 2 hours from 8 AM to 5 PM",
    "Schedule a routine every Monday and Friday at 8 AM",
    "Set up a routine every 2 minutes",
    "Schedule a routine every day at 25:00",
    "Schedule a routine every day at 8 AM and 9 AM",
    "Schedule a routine every week",
    "Schedule a monthly report at 8 AM",
    "Check the queue every 2 hours at 8 AM",
    "Remind me every morning at 7 PM",
  ]) assert.equal(detectRoutineRequest(prompt)?.kind, "clarify", prompt);
});

test("the proposed label continues to use the existing workspace timezone scheduler", () => {
  const proposed = detectRoutineRequest("Send a report every Friday at 7:15 PM");
  assert.ok(proposed?.kind === "proposal");
  assert.equal(nextRunAt(proposed.schedule, "Asia/Kolkata", new Date("2026-12-25T00:00:00Z"))?.toISOString(), "2026-12-25T13:45:00.000Z");
});
