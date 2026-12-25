import { parseSchedule } from "./scheduler.ts";

export type RoutineRequest = { kind: "proposal"; schedule: string } | { kind: "clarify"; message: string };

const CLARIFY = "I can draft a recurring routine, but I need one supported cadence and an unambiguous time in your workspace time zone. Restate the task with a schedule such as “Weekdays at 8:30 AM” or “Every 30 minutes.” No routine has been saved.";
const DIRECT = /^(?:remind me\b|schedule\s+\S|automate\s+\S|(?:create|set up|add|start)\s+(?:me\s+)?(?:(?:a|an|new|recurring|daily|weekly|hourly)\s+)*(?:routine|reminder)\b)/i;
const TASK = /^(?:check|send|run|review|monitor|report|prepare|summari[sz]e|fetch|brief|watch|collect|notify me|email me|look up|search)\b/i;
const EXPLICIT = /\b(?:every|each)\s+(?:(\d{1,3})\s+(minutes?|hours?)|(hour|day|morning|afternoon|evening|night|weekdays?|week(?:\s+on\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))?|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/gi;
const WEEKDAY = /^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/;

const clarify = (): RoutineRequest => ({ kind: "clarify", message: CLARIFY });
const proposal = (schedule: string): RoutineRequest => parseSchedule(schedule) ? { kind: "proposal", schedule } : clarify();

function clockLabel(hours: string, minutes: string | undefined, meridiem: string | undefined, word: string): string | null {
  const hour = Number(hours), minute = Number(minutes ?? 0);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  let period = meridiem?.replace(/\./g, "").toUpperCase();
  const explicit24Hour = !period && (hour === 0 || hour >= 13 || (hours.length === 2 && hours.startsWith("0")));
  const pmContext = word === "afternoon" || word === "evening";
  if (explicit24Hour) {
    if ((word === "morning" && hour >= 12) || (pmContext && hour < 12)) return null;
    return hours.padStart(2, "0") + ":" + String(minute).padStart(2, "0");
  }
  // Without a period, a 1–12 hour needs either an explicit part of day or clarification.
  if (!period && hour >= 1 && hour <= 11) period = word === "morning" ? "AM" : pmContext ? "PM" : undefined;
  if (!period || hour < 1 || hour > 12) return null;
  if ((word === "morning" && period === "PM") || (pmContext && period === "AM")) return null;
  return hour + ":" + String(minute).padStart(2, "0") + " " + period;
}

/**
 * A narrow deterministic recognizer, not a general natural-language scheduler.
 * Only explicit creation/recurring task requests get a draft; generic mentions
 * stay in chat. Ambiguous and unsupported time expressions never become a guessed
 * recurring schedule, and every proposal still uses the existing validator.
 */
export function detectRoutineRequest(prompt: string): RoutineRequest | null {
  const text = prompt.trim().replace(/^(?:please[\s,]+)?(?:(?:can|could|would)\s+you\s+)?(?:please[\s,]+)?/i, "").trim().toLowerCase();
  if (!text || /^(?:don't|do not|never|not|stop|cancel|pause|delete|remove|disable|no)\b/.test(text)) return null;
  if (/\b(?:don't|do not|never|no need to)\s+(?:schedule|remind me|automate|(?:create|set up)\s+(?:a\s+)?routine)\b/.test(text)) return null;
  const explicit = [...text.matchAll(EXPLICIT)];
  const recurring = explicit.length > 0
    || /\b(?:every|each)\s+(?:month|year|\d+\s+(?:seconds?|days?|weeks?|months?|years?))\b/.test(text)
    || /\b(?:daily|weekly|hourly|weekdays|monthly|yearly)(?=\s+(?:at|on)\b|\s*[.!?]?$)/.test(text);
  const leadingTask = /^(?:every|each|daily|weekly|weekdays|hourly)\b[^,]*,\s*(.+)$/.exec(text)?.[1];
  const explicitTail = explicit[0]?.index === 0 ? text.slice(explicit[0][0].length).trim().replace(/^at\s+\d{1,2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?(?![\w:])/, "").trim() : null;
  const taskText = leadingTask ?? explicitTail ?? text;
  if (!DIRECT.test(taskText) && !(recurring && TASK.test(taskText))) return null;

  if (explicit.length > 1
    || /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s*(?:and|or|,|&)\s*(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(text)
    || /\b(?:starting|beginning|ending|until|through)\s+(?:on\s+)?(?:today|tomorrow|next\b|this\b|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|morning|afternoon|evening|night|noon|midnight|\d)/.test(text)
    || /\b(?:from|between)\s+\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\s+(?:to|and|until)\s+\d/.test(text)
    || /\bexcept\s+(?:weekends?|weekdays?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(text)
    || /\bfor\s+\d+\s+(?:minutes?|hours?|days?|weeks?|months?)\b/.test(text)
    || /\b(?:africa|america|antarctica|asia|atlantic|australia|europe|indian|pacific|etc)\/[a-z_]+/i.test(text)) return clarify();

  const clocks = [...text.matchAll(/\bat\s+(\d{1,2})(?::(\d{2}))?(?:\s*([ap]\.?m\.?))?(?![\w:])/gi)];
  let word = explicit[0]?.[3] ?? "";
  let interval: string | null = null;
  if (explicit[0]?.[1]) {
    const n = Number(explicit[0][1]);
    const unit = explicit[0][2].replace(/s$/, "");
    interval = "Every " + n + " " + unit + (n === 1 ? "" : "s");
  } else if (word === "hour") interval = "Every hour";

  if (!explicit.length) {
    const modes = [/\bdaily\b/.test(text) ? "day" : "", /\bweekdays?\b/.test(text) ? "weekdays" : "", /\bweekly\b/.test(text) ? "week" : "", /\bhourly\b/.test(text) ? "hour" : ""].filter(Boolean);
    if (modes.length !== 1) return clarify();
    word = modes[0];
    if (word === "hour") interval = "Every hour";
    else if (word === "week") {
      const days = [...text.matchAll(/\bon\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g)];
      if (days.length !== 1) return clarify();
      word = days[0][1];
    }
  }
  if (interval) return clocks.length ? clarify() : proposal(interval);
  if (word.startsWith("week on ")) word = word.slice("week on ".length);
  if (clocks.length !== 1 || !word || word === "week") return clarify();
  const clock = clocks[0];
  const tail = text.slice((clock.index ?? 0) + clock[0].length);
  if (/^\s*(?:and|or|,)\s*(?:at\s+)?(?:\d|[ap]\.?m\.?\b)/.test(tail)
    || /^[\s,(]*(?:utc|gmt|ist|est|edt|cst|cdt|mst|mdt|pst|pdt|cet|cest|bst|jst|sgt|aest|aedt)\b/.test(tail)
    || /^\s*[+-]\d{2}(?::?\d{2})?\b/.test(tail)) return clarify();
  const time = clockLabel(clock[1], clock[2], clock[3], word);
  if (!time) return clarify();
  if (word === "weekday" || word === "weekdays") return proposal("Weekdays at " + time);
  if (WEEKDAY.test(word)) return proposal("Every " + word[0].toUpperCase() + word.slice(1) + " at " + time);
  if (["day", "morning", "afternoon", "evening", "night"].includes(word)) return proposal("Every day at " + time);
  return clarify();
}
