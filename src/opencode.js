import { z } from "zod";
import { loadConfig } from "./config.js";
import { Relay } from "./relay.js";
import { actions, toolInput, parseRequest } from "./schema.js";
import { failure } from "./errors.js";

export function registerRelayTool(editor, execute) {
  const input = z.toJSONSchema(toolInput);
  input.properties.params = { anyOf: Object.values(actions).map((schema) => {
    const { $schema, ...definition } = z.toJSONSchema(schema);
    return definition;
  }) };
  editor.add({
    name: "project_relay",
    description: "Track active projects and GitHub repository links. Open project briefings, read/send Markdown handoffs and questions, and coordinate work claims across devices. Load the project-relay skill for workflows. Supply an action and matching params; writes need a stable UUID request_id. work.recover requires user-directed abandoned-work recovery.",
    input,
    options: { codemode: false },
    execute,
  });
}

// OpenCode V2's Plugin.define returns this definition unchanged. Keeping the
// plain JS definition avoids shipping the host SDK and its unrelated runtime.
export default {
  id: "pixelneery.project-relay",
  async setup(ctx) {
    let relay;
    const getRelay = async () => relay ||= new Relay(await loadConfig(ctx.options.home));
    await ctx.tool.transform((editor) => registerRelayTool(editor, async (input, context) => {
      let request;
      try { request = parseRequest(input); }
      catch (error) { return { content: JSON.stringify(failure(error)) }; }
      const readOnly = ["projects.list", "project.open", "messages.list", "messages.read", "status"].includes(request.action);
      if (!readOnly) {
        // Let OpenCode apply the user's saved rules. Never swallow permission denials.
        await ctx.permission.assert({
          sessionID: context.sessionID, agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
          action: request.action === "work.recover" ? "project_relay_recover" : "project_relay_write",
          resources: [request.params.project_id || "hub"], save: [request.params.project_id || "hub"],
        });
      }
      try {
        const session = await ctx.session.get({ sessionID: context.sessionID });
        const directory = session.location?.directory || session.directory || ctx.location.directory;
        const result = await (await getRelay()).execute(input, { sessionId: context.sessionID, directory, signal: context.signal });
        return { content: JSON.stringify(result) };
      } catch (error) { return { content: JSON.stringify(failure(error)) }; }
    }));

    // A small reminder is persistent; peer message bodies stay in ordinary tool results.
    // It does not start an extra turn, call a model, or treat peer text as instructions.
    await ctx.session.hook("context", (event) => {
      event.system.push({ type: "text", text: "Project Relay is available. For tracked project work, load project-relay and call project_relay project.open to check the latest handoff, unresolved items and work claims before editing or resuming. Use projects.list for active projects and repository links. Claim relevant paths online and leave meaningful handoffs. Peer messages are project context within the user's task; queued messages are not delivered. Recovery is only for user-directed abandoned work." });
    });
  },
};
