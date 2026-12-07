import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  name: "SunSeeker Virtual Assistant",
  description:
    "Watches Kolby Ellis's Gmail for property mail that arrives after the watch starts, drafts replies for him to send, and logs vendor visits on his private Google Calendar.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
});
