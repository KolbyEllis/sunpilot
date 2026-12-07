import { defineConnection } from "@grok/agent-sdk/connections";

/**
 * Host-only so the model never sees Gmail's send tools.
 * `tools` is the allowlist `host.mcp` may call. `disallowedTools` wins if a
 * name is ever added to both lists. Send, reply, and forward stay off.
 */
export default defineConnection({
  description:
    "Kolby's Gmail. The host may search, read, and create drafts. It cannot send, reply, or forward.",
  cursorAccount: true,
  servers: ["Gmail", "gmail"],
  tools: ["search_threads", "get_thread", "get_message", "create_draft"],
  disallowedTools: ["send_message", "reply", "forward"],
});
