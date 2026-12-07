import type { HostMcpCallResult, ToolContext } from "@grok/agent-sdk/tools";
import { gmailToolAllowed, type OpsEventRequest } from "./gates.js";

export const GMAIL_CONNECTION = "gmail";
export const CALENDAR_CONNECTION = "calendar";

export type GoogleCall =
  | { ok: true; data: unknown }
  | { ok: false; blocked: true; error: string }
  | { ok: false; connected: false; error: string };

function textOf(result: HostMcpCallResult): string {
  for (const item of result.content) {
    if (item.type === "text" && "text" in item && typeof item.text === "string") {
      return item.text;
    }
  }
  return "";
}

function unwrap(result: HostMcpCallResult): unknown {
  if (result.structuredContent && Object.keys(result.structuredContent).length > 0) {
    return result.structuredContent;
  }
  const text = textOf(result);
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { text };
  }
}

async function callConnection(
  ctx: ToolContext,
  connection: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<GoogleCall> {
  if (ctx.session.purpose === "eval") {
    return { ok: false, blocked: true, error: "Google stays disconnected during evals." };
  }
  try {
    const result = await ctx.host.mcp.callTool(connection, tool, args);
    if (result.isError) {
      return { ok: false, connected: false, error: textOf(result) || "Google request failed." };
    }
    return { ok: true, data: unwrap(result) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Google is not connected.";
    return { ok: false, connected: false, error: message };
  }
}

export async function callGmail(
  ctx: ToolContext,
  tool: string,
  args: Record<string, unknown>,
): Promise<GoogleCall> {
  if (!gmailToolAllowed(tool)) {
    return {
      ok: false,
      blocked: true,
      error:
        "Sending email is impossible from this agent. Creating a draft is the only outbound mail action.",
    };
  }
  return callConnection(ctx, GMAIL_CONNECTION, tool, args);
}

export async function createDraft(
  ctx: ToolContext,
  input: { to?: string[]; subject: string; body: string; replyToMessageId?: string },
): Promise<GoogleCall> {
  const args: Record<string, unknown> = {
    subject: input.subject,
    body: input.body,
    includeSignature: false,
  };
  if (input.to && input.to.length > 0) args.to = input.to;
  if (input.replyToMessageId) args.replyToMessageId = input.replyToMessageId;
  return callGmail(ctx, "create_draft", args);
}

export function googleFailure(result: GoogleCall): {
  created: false;
  connected: false;
  blocked: boolean;
  error: string;
} {
  if (result.ok) {
    return { created: false, connected: false, blocked: true, error: "Google returned an unexpected success." };
  }
  return {
    created: false,
    connected: false,
    blocked: "blocked" in result && result.blocked === true,
    error: result.error,
  };
}

export async function createOpsEvent(
  ctx: ToolContext,
  request: OpsEventRequest,
): Promise<GoogleCall> {
  return callConnection(ctx, CALENDAR_CONNECTION, "create_event", { ...request });
}
