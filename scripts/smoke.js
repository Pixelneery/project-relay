// Read-only, live adapter smoke check. Does not publish messages or claims.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../bin/relay.js", import.meta.url)), "mcp"],
  stderr: "inherit",
});
const client = new Client({ name: "relay-smoke-check", version: "0.1.0-alpha.1" });
try {
  await client.connect(transport);
  const available = await client.listTools();
  if (!available.tools.some((tool) => tool.name === "project_relay")) throw new Error("Relay tool was not advertised.");
  const response = await client.callTool({ name: "project_relay", arguments: { action: "projects.list", params: {} } });
  const result = JSON.parse(response.content[0].text);
  if (!result.ok) throw new Error(JSON.stringify(result));
  console.log(JSON.stringify({ tool: "project_relay", status: result.status, projects: result.data.items.map((project) => ({ name: project.name, repositories: project.repositories.map((repository) => repository.url) })), hub_commit: result.freshness.hub_commit }, null, 2));
} finally { await client.close(); }
