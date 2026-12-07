/** Junk Gmail drops before the model sees a message. Updates stay: vendors land there. */
const JUNK_LABELS = new Set([
  "SPAM",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_FORUMS",
]);

/** Tools that send mail. The Gmail connection also denies these. */
const SEND_TOOLS = new Set(["send_message", "reply", "forward"]);

const GMAIL_TOOLS = new Set([
  "search_threads",
  "get_thread",
  "get_message",
  "create_draft",
]);

export const ARMED_KEY = "mail:armedAt";

export function mailOpenKey(messageId: string): string {
  return `mail:open:${messageId}`;
}

export function mailHandledKey(messageId: string): string {
  return `mail:handled:${messageId}`;
}

export function mailDraftKey(messageId: string): string {
  return `mail:draft:${messageId}`;
}

export function isJunkLabel(labelIds: readonly string[]): boolean {
  return labelIds.some((label) => JUNK_LABELS.has(label));
}

/** True only for read tools and create_draft. Send, reply, and forward are false. */
export function gmailToolAllowed(tool: string): boolean {
  if (SEND_TOOLS.has(tool)) return false;
  return GMAIL_TOOLS.has(tool);
}

export function phoenixCivilDate(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Phoenix",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/** Gmail `after:` is a civil date, inclusive of that midnight. */
export function gmailAfterQuery(armedAtIso: string): string {
  const day = phoenixCivilDate(new Date(armedAtIso)).replaceAll("-", "/");
  return `in:inbox is:unread -in:spam -category:promotions -category:social -category:forums after:${day}`;
}

export function messageInstantMs(message: {
  date?: unknown;
  internalDate?: unknown;
}): number | null {
  if (typeof message.internalDate === "string" && /^\d+$/.test(message.internalDate)) {
    const ms = Number(message.internalDate);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof message.date === "string") {
    const ms = Date.parse(message.date);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** Mail at or before the watch start is the backlog and is ignored. */
export function arrivedAfterWatch(messageMs: number | null, armedAtIso: string): boolean {
  if (messageMs === null) return false;
  const armedMs = Date.parse(armedAtIso);
  if (Number.isNaN(armedMs)) return false;
  return messageMs > armedMs;
}

export function slugId(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug.length > 0 ? slug : "property";
}

export function nextCivilDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + 1);
  return utc.toISOString().slice(0, 10);
}

export function plusMinutes(
  date: string,
  time: string,
  minutes: number,
): { date: string; time: string } {
  const [hour, minute] = time.split(":").map(Number);
  const total = hour * 60 + minute + minutes;
  const dayOffset = Math.floor(total / (24 * 60));
  const wrapped = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
  let next = date;
  for (let i = 0; i < dayOffset; i += 1) next = nextCivilDate(next);
  const hh = String(Math.floor(wrapped / 60)).padStart(2, "0");
  const mm = String(wrapped % 60).padStart(2, "0");
  return { date: next, time: `${hh}:${mm}` };
}

export type OpsEventInput = {
  kind: "dispatch" | "follow_up" | "payment" | "estimate";
  date: string;
  time?: string;
  property: string;
  vendor?: string;
  summary: string;
  detail?: string;
};

/** Calendar write payload. Guests are not a field, so Google cannot email a vendor. */
export type OpsEventRequest = {
  summary: string;
  description: string;
  location: string;
  startTime: string;
  endTime: string;
  timeZone: "America/Phoenix";
  allDay: boolean;
  calendarId: "primary";
  notificationLevel: "NONE";
  availability: "AVAILABILITY_FREE";
  addGoogleMeetUrl: false;
};

export function opsEventKey(input: OpsEventInput): string {
  const vendor = slugId(input.vendor ?? "none");
  const when = input.time ?? "all-day";
  return `ops:${input.kind}:${input.date}:${slugId(input.property)}:${vendor}:${when}`;
}

export function buildOpsEvent(input: OpsEventInput): OpsEventRequest {
  const lines = [
    input.detail?.trim() ?? "",
    input.vendor ? `Vendor: ${input.vendor}` : "",
    `Property: ${input.property}`,
    "Private operations log. No guests were invited.",
  ].filter((line) => line.length > 0);
  if (input.time) {
    const end = plusMinutes(input.date, input.time, 30);
    return {
      summary: input.summary,
      description: lines.join("\n"),
      location: input.property,
      startTime: `${input.date}T${input.time}:00`,
      endTime: `${end.date}T${end.time}:00`,
      timeZone: "America/Phoenix",
      allDay: false,
      calendarId: "primary",
      notificationLevel: "NONE",
      availability: "AVAILABILITY_FREE",
      addGoogleMeetUrl: false,
    };
  }
  return {
    summary: input.summary,
    description: lines.join("\n"),
    location: input.property,
    startTime: input.date,
    endTime: nextCivilDate(input.date),
    timeZone: "America/Phoenix",
    allDay: true,
    calendarId: "primary",
    notificationLevel: "NONE",
    availability: "AVAILABILITY_FREE",
    addGoogleMeetUrl: false,
  };
}
