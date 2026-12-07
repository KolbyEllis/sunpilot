import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "A property question reads memory and does not draft or touch the calendar.",
  async test(t) {
    await t.send(
      "Which properties do you have on file? Use property-memory. Do not check mail, draft, or touch the calendar.",
    );
    t.succeeded();
    t.calledTool("property-memory");
    t.notCalledTool("save-draft");
    t.notCalledTool("log-ops-event");
  },
});
