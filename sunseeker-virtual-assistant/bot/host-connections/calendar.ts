import { defineConnection } from "@grok/agent-sdk/connections";

/**
 * Host-only. The model reaches Calendar through log-ops-event, which strips
 * guests and sets notificationLevel NONE so vendors are not emailed.
 */
export default defineConnection({
  description: "Kolby's Google Calendar. Private operations log on his primary calendar.",
  cursorAccount: true,
  servers: ["Google Calendar", "google-calendar"],
  tools: ["create_event", "list_events", "get_event", "list_calendars"],
  disallowedTools: ["respond_to_event"],
});
