import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { isJunkLabel, mailDraftKey, mailHandledKey, mailOpenKey } from "../lib/gates.js";
import { createDraft, googleFailure } from "../lib/google.js";

const email = z.string().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);

const inputSchema = z.object({
  mode: z.enum(["draft", "skip"]),
  messageId: z.string().min(1).max(128).optional(),
  to: z.array(email).max(5).optional(),
  subject: z.string().min(1).max(200).optional(),
  body: z.string().min(1).max(2000).optional(),
  labelIds: z.array(z.string()).optional(),
});

type DraftInput = z.infer<typeof inputSchema>;

function draftIdOf(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("draftId" in value) || typeof value.draftId !== "string") return null;
  return value.draftId;
}

export default defineTool({
  description:
    "Create a Gmail draft Kolby can review, or skip a new message that needs no reply. Refuses spam and any message from before the watch started. Cannot send, reply, forward, or send a draft.",
  inputSchema,
  effect: "idempotent",
  dryRunResult: (input: DraftInput) => ({
    created: false,
    dryRun: true,
    mode: input.mode,
    messageId: input.messageId ?? null,
  }),
  async execute(input, ctx) {
    if (ctx.session.purpose === "eval") {
      return { created: false, blocked: true, reason: "eval" };
    }
    const labels = input.labelIds ?? [];
    if (isJunkLabel(labels)) {
      if (input.messageId && (await ctx.host.kv.get(mailOpenKey(input.messageId))) !== undefined) {
        await ctx.host.kv.put(mailHandledKey(input.messageId), {
          action: "skip",
          reason: "junk",
          at: ctx.now().toISOString(),
        });
      }
      return {
        created: false,
        blocked: true,
        reason: "junk",
        error: "Spam and promotions are ignored. No draft was created.",
      };
    }
    if (input.messageId) {
      const open = await ctx.host.kv.get(mailOpenKey(input.messageId));
      if (open === undefined) {
        return {
          created: false,
          blocked: true,
          reason: "backlog",
          error:
            "This message arrived before the assistant started watching, or it was not in the new-mail list. No draft was created.",
        };
      }
      const existing = await ctx.host.kv.get(mailDraftKey(input.messageId));
      if (existing !== undefined) {
        return {
          created: true,
          duplicate: true,
          draftId: draftIdOf(existing),
          messageId: input.messageId,
        };
      }
    }
    if (input.mode === "skip") {
      if (!input.messageId) {
        return { created: false, blocked: true, error: "A skip needs the message id from check-inbox." };
      }
      await ctx.host.kv.put(mailHandledKey(input.messageId), {
        action: "skip",
        at: ctx.now().toISOString(),
      });
      return { created: false, skipped: true, messageId: input.messageId };
    }
    if (!input.subject || !input.body) {
      return { created: false, blocked: true, error: "A draft needs a subject and a plain-text body." };
    }
    if (!input.messageId && (!input.to || input.to.length === 0)) {
      return { created: false, blocked: true, error: "A new draft needs at least one recipient." };
    }
    const result = await createDraft(ctx, {
      to: input.to,
      subject: input.subject,
      body: input.body,
      replyToMessageId: input.messageId,
    });
    if (!result.ok) return googleFailure(result);
    const data = result.data;
    const draftId =
      isRecord(data) && typeof data.id === "string"
        ? data.id
        : null;
    const viewUrl = isRecord(data) && typeof data.viewUrl === "string" ? data.viewUrl : null;
    if (input.messageId) {
      await ctx.host.kv.put(mailDraftKey(input.messageId), {
        draftId,
        at: ctx.now().toISOString(),
      });
      await ctx.host.kv.put(mailHandledKey(input.messageId), {
        action: "draft",
        draftId,
        at: ctx.now().toISOString(),
      });
    }
    return { created: true, draftId, viewUrl, messageId: input.messageId ?? null };
  },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
