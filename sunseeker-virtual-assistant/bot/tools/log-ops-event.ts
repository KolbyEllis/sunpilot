import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { buildOpsEvent, opsEventKey, type OpsEventInput } from "../lib/gates.js";
import { createOpsEvent, googleFailure } from "../lib/google.js";

const inputSchema = z.object({
  kind: z.enum(["dispatch", "follow_up", "payment", "estimate"]),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  property: z.string().min(1).max(200),
  vendor: z.string().max(120).optional(),
  summary: z.string().min(1).max(140),
  detail: z.string().max(1000).optional(),
});

function eventIdOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  if ("eventId" in value && typeof value.eventId === "string") return value.eventId;
  return null;
}

export default defineTool({
  description:
    "Add a private operations event on Kolby's primary Google Calendar in America/Phoenix. One vendor at one house. Never invites guests and never emails vendors. Use for a dispatch, a follow-up, a payment, or an estimate.",
  inputSchema,
  effect: "idempotent",
  dryRunResult: (input: OpsEventInput) => ({
    created: false,
    dryRun: true,
    key: opsEventKey(input),
  }),
  async execute(input, ctx) {
    if (ctx.session.purpose === "eval") {
      return { created: false, blocked: true, reason: "eval" };
    }
    const key = opsEventKey(input);
    const prior = await ctx.host.kv.get(key);
    const priorId = eventIdOf(prior);
    if (prior !== undefined) {
      return { created: true, duplicate: true, eventId: priorId, key };
    }
    const request = buildOpsEvent(input);
    const result = await createOpsEvent(ctx, request);
    if (!result.ok) return googleFailure(result);
    const data = result.data;
    const eventId =
      typeof data === "object" && data !== null && "id" in data && typeof data.id === "string"
        ? data.id
        : null;
    await ctx.host.kv.put(key, { eventId, at: ctx.now().toISOString() });
    return {
      created: true,
      eventId,
      key,
      timeZone: request.timeZone,
      notificationLevel: request.notificationLevel,
      guests: 0,
    };
  },
});
