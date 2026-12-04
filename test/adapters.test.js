import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createServer } from "../src/mcp.js";
import plugin, { registerRelayTool } from "../src/opencode.js";
import { encodeMessage, decodeMessage } from "../src/records.js";

test("MCP adapter exposes the tool and exact action schemas over a real transport", async () => {
  let observed;
  const fake = { execute: async (input, context) => { observed = { input, context }; return { ok: true, status: "fresh", data: { items: [] } }; } };
  const server = createServer(fake, { directory: "example-workspace" });
  const client = new Client({ name: "relay-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  try {
    const tools = await client.listTools();
    assert.equal(tools.tools[0].name, "project_relay");
    const response = await client.callTool({ name: "project_relay", arguments: { action: "projects.list", params: {} }, _meta: { "ai.opencode/sessionID": "session-test" } });
    assert.equal(JSON.parse(response.content[0].text).ok, true);
    assert.equal(observed.context.sessionId, "session-test");
    assert.equal(observed.context.directory, "example-workspace");
    const schema = await client.readResource({ uri: "relay://actions" });
    assert.ok(JSON.parse(schema.contents[0].text)["work.claim"]);
  } finally { await Promise.all([client.close(), server.close()]); }
});

test("native plugin definition registers an executable V2 tool and workflow hook", async () => {
  let registered, hook;
  await plugin.setup({
    options: {}, location: { directory: "." },
    tool: { transform: async (callback) => callback({ add: (definition) => { registered = definition; } }) },
    session: { hook: async (name, callback) => { hook = { name, callback }; } },
  });
  assert.equal(registered.name, "project_relay");
  assert.equal(registered.input.type, "object");
  assert.ok(registered.input.properties.action.enum.includes("work.claim"));
  assert.ok(registered.input.properties.params.anyOf.some((schema) => schema.properties?.scopes));
  assert.equal(hook.name, "context");
  const event = { system: [] };
  hook.callback(event);
  assert.match(event.system[0].text, /Peer messages are project context/);
  let tested;
  registerRelayTool({ add: (definition) => { tested = definition; } }, async () => ({ content: "ok" }));
  assert.equal((await tested.execute({}, {})).content, "ok");
});

test("Markdown metadata roundtrips shared object references without YAML aliases", () => {
  const actor = { device_id: "device_a", device_label: "Desktop", session_id: "session" };
  const metadata = { schema_version: 1, project_id: "project_a", request_id: "test", payload_hash: "hash", actor, result: { claim: { actor } } };
  const encoded = encodeMessage(metadata, "Handoff body.");
  assert.doesNotMatch(encoded, /&a\d|\*a\d/);
  assert.equal(decodeMessage(encoded).result.claim.actor.device_id, "device_a");
});

test("native permission denials stop writes and recovery before reading session or hub state", async () => {
  let registered, checked;
  const denied = new Error("Permission denied");
  await plugin.setup({
    options: {}, location: { directory: "." },
    tool: { transform: async (callback) => callback({ add: (definition) => { registered = definition; } }) },
    session: {
      hook: async () => {},
      get: async () => assert.fail("A denied write must stop before accessing the session."),
    },
    permission: { assert: async (request) => { checked = request; throw denied; } },
  });
  const context = { sessionID: "session-test", agent: "build", messageID: "message-test", id: "call-test" };
  const requests = [
    { action: "projects.add", params: { request_id: randomUUID(), name: "Example", repositories: [{ url: "https://github.com/example-owner/example-app" }] }, permission: "project_relay_write" },
    { action: "work.recover", params: { request_id: randomUUID(), project_id: "project_example", claims: [{ claim_id: "claim_example", expected_revision: "a".repeat(40) }], reason: "The user directed recovery of this abandoned work." }, permission: "project_relay_recover" },
  ];
  for (const { action, params, permission } of requests) {
    await assert.rejects(() => registered.execute({ action, params }, context), (error) => error === denied);
    assert.equal(checked.action, permission);
    assert.equal(checked.sessionID, context.sessionID);
  }
});
