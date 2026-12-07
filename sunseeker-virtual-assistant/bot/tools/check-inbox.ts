import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import {
  ARMED_KEY,
  arrivedAfterWatch,
  gmailAfterQuery,
  isJunkLabel,
  mailHandledKey,
  mailOpenKey,
  messageInstantMs,
} from "../lib/gates.js";
import { callGmail } from "../lib/google.js";

const PAGE_SIZE = 10;
const PAGE_CAP = 3;
const RETURN_CAP = 5;
const BODY_CAP = 2500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function labelIds(record: Record<string, unknown>): string[] {
  const value = record.labelIds;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function threadsOf(data: unknown): Record<string, unknown>[] {
  if (!isRecord(data) || !Array.isArray(data.threads)) return [];
  return data.threads.filter(isRecord);
}

function messagesOf(record: unknown): Record<string, unknown>[] {
  if (!isRecord(record) || !Array.isArray(record.messages)) return [];
  return record.messages.filter(isRecord);
}

function clip(text: string): string {
  if (text.length <= BODY_CAP) return text;
  return `${text.slice(0, BODY_CAP)}…`;
}

type InboxMessage = {
  messageId: string;
  threadId: string;
  receivedAt: string;
  from: string | null;
  subject: string | null;
  labelIds: string[];
  body: string;
};

export default defineTool({
  description:
    "List property mail that arrived after this assistant started watching. The first call only starts the watch and returns nothing. Older mail, spam, and promotions are omitted. Does not send email.",
  inputSchema: z.object({}),
  effect: "idempotent",
  dryRunResult: { armed: true, messages: [], dryRun: true },
  async execute(_input, ctx) {
    if (ctx.session.purpose === "eval") {
      return { armed: true, messages: [], eval: true };
    }
    const existing = await ctx.host.kv.get(ARMED_KEY);
    if (typeof existing !== "string") {
      const armedAt = ctx.now().toISOString();
      await ctx.host.kv.put(ARMED_KEY, armedAt);
      return {
        armed: true,
        armedAt,
        messages: [],
        backlog: "ignored",
        note: "Watching from this moment. Mail already in the inbox was left alone. No drafts were created.",
      };
    }
    const armedAt = existing;
    const messages: InboxMessage[] = [];
    let pageToken: string | undefined;
    let connectedError: string | undefined;
    for (let page = 0; page < PAGE_CAP && messages.length < RETURN_CAP; page += 1) {
      const listed = await callGmail(ctx, "search_threads", {
        query: gmailAfterQuery(armedAt),
        pageSize: PAGE_SIZE,
        includeTrash: false,
        view: "THREAD_VIEW_SUMMARY",
        ...(pageToken ? { pageToken } : {}),
      });
      if (!listed.ok) {
        connectedError = listed.error;
        break;
      }
      for (const thread of threadsOf(listed.data)) {
        if (messages.length >= RETURN_CAP) break;
        const threadId = stringField(thread, "id");
        if (!threadId) continue;
        const preview = messagesOf(thread).at(-1);
        const previewId = preview ? stringField(preview, "id") : undefined;
        const previewMs = preview ? messageInstantMs(preview) : null;
        if (
          previewId &&
          previewMs !== null &&
          !arrivedAfterWatch(previewMs, armedAt) &&
          (await ctx.host.kv.get(mailHandledKey(previewId))) === undefined
        ) {
          await ctx.host.kv.put(mailHandledKey(previewId), {
            action: "skip",
            reason: "backlog",
            at: ctx.now().toISOString(),
          });
          continue;
        }
        const full = await callGmail(ctx, "get_thread", {
          threadId,
          messageFormat: "PLAIN_TEXT",
        });
        const newest = full.ok ? messagesOf(full.data).at(-1) : preview;
        if (!newest) continue;
        const messageId = stringField(newest, "id");
        if (!messageId) continue;
        if ((await ctx.host.kv.get(mailHandledKey(messageId))) !== undefined) continue;
        const labels = labelIds(newest);
        if (isJunkLabel(labels)) {
          await ctx.host.kv.put(mailHandledKey(messageId), {
            action: "skip",
            reason: "junk",
            at: ctx.now().toISOString(),
          });
          continue;
        }
        const receivedMs = messageInstantMs(newest);
        if (receivedMs === null) continue;
        if (!arrivedAfterWatch(receivedMs, armedAt)) {
          await ctx.host.kv.put(mailHandledKey(messageId), {
            action: "skip",
            reason: "backlog",
            at: ctx.now().toISOString(),
          });
          continue;
        }
        const receivedAt = new Date(receivedMs).toISOString();
        await ctx.host.kv.put(mailOpenKey(messageId), { receivedAt, threadId });
        const body = stringField(newest, "plaintextBody") ?? stringField(newest, "snippet") ?? "";
        messages.push({
          messageId,
          threadId,
          receivedAt,
          from: stringField(newest, "sender") ?? null,
          subject: stringField(newest, "subject") ?? null,
          labelIds: labels,
          body: clip(body),
        });
      }
      pageToken = isRecord(listed.data) ? stringField(listed.data, "nextPageToken") : undefined;
      if (!pageToken) break;
    }
    if (connectedError && messages.length === 0) {
      return { armed: true, armedAt, messages: [], connected: false, error: connectedError };
    }
    return { armed: true, armedAt, messages };
  },
});
