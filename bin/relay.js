#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { uuid } from "../src/util.js";
import { Relay } from "../src/relay.js";
import { HubStore } from "../src/store.js";
import { saveConfig, loadConfig, relayHome } from "../src/config.js";
import { failure, requireThat } from "../src/errors.js";
import { installOpenCode } from "../src/install.js";
import { actionNames } from "../src/schema.js";

const help = `Project Relay: shared projects and Markdown handoffs across devices

relay setup --hub https://github.com/YOUR-ACCOUNT/relay-hub.git --device Desktop [--initialize-hub]
relay install [--mode plugin|mcp] [--config-dir <OpenCode config directory>]
relay projects                          List active projects and repository links
relay open [project name]               Briefing for a project or current repository
relay status                            Connection, identity, and pending messages
relay sync                              Refresh and publish queued ordinary messages
relay call <action> [--file input.json]  Action params as JSON; omit --file to read stdin
relay mcp                               Start the MCP stdio server

Optional --home sets device-local Relay state. PROJECT_RELAY_HOME also works.
Use --session for CLI claims spanning commands; defaults to OPENCODE_SESSION_ID or cli.
relay call generates request_id for new writes when missing. Retry with the returned ID.
Available actions: ${actionNames.join(", ")}
`;

async function main() {
  const parsed = parseArgs({ allowPositionals: true, options: {
    hub: { type: "string" }, device: { type: "string" }, branch: { type: "string" }, home: { type: "string" },
    "initialize-hub": { type: "boolean" }, "config-dir": { type: "string" }, mode: { type: "string", default: "plugin" },
    file: { type: "string" }, session: { type: "string" }, help: { type: "boolean", short: "h" },
  } });
  const [command, ...rest] = parsed.positionals, options = parsed.values;
  if (!command || options.help || command === "help") { process.stdout.write(help); return; }
  const home = options.home || relayHome();
  if (options.home) process.env.PROJECT_RELAY_HOME = options.home;
  if (command === "setup") {
    requireThat(options.hub, "INVALID_INPUT", "Supply --hub with your hub repository URL.");
    const config = await saveConfig({ home, hub_url: options.hub, hub_branch: options.branch || "relay-data", device_label: options.device });
    const store = new HubStore(config);
    const result = options["initialize-hub"] ? await store.initialize() : await store.read({ allowCached: false });
    process.stdout.write(JSON.stringify({ ok: true, device_id: config.device_id, device_label: config.device_label, hub_url: config.hub_url, hub_branch: config.hub_branch, initialized: result.initialized || false, freshness: result.freshness }, null, 2) + "\n");
    return;
  }
  if (command === "install") {
    requireThat(["plugin", "mcp"].includes(options.mode), "INVALID_INPUT", "Use --mode plugin or --mode mcp.");
    process.stdout.write(JSON.stringify(await installOpenCode({ configDirectory: options["config-dir"], mode: options.mode }), null, 2) + "\n");
    return;
  }
  if (command === "mcp") { await (await import("../src/mcp.js")).startMcp(); return; }
  const relay = new Relay(await loadConfig(home));
  let input;
  if (command === "call") {
    requireThat(actionNames.includes(rest[0]), "INVALID_ACTION", "Supply a supported action after call.");
    let raw = "";
    if (options.file) raw = await readFile(options.file, "utf8");
    else for await (const chunk of process.stdin) raw += chunk.toString();
    const params = JSON.parse(raw || "{}");
    if (!["projects.list", "project.open", "messages.list", "messages.read", "status", "sync"].includes(rest[0]) && !params.request_id) params.request_id = uuid();
    input = { action: rest[0], params };
  } else {
    const commands = { projects: "projects.list", open: "project.open", status: "status", sync: "sync" };
    requireThat(commands[command], "INVALID_ACTION", "Unknown command. Use relay --help.");
    input = { action: commands[command], params: command === "open" && rest.length ? { query: rest.join(" ") } : {} };
  }
  const result = await relay.execute(input, { directory: process.cwd(), sessionId: options.session || process.env.OPENCODE_SESSION_ID || "cli" });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => { process.stderr.write(JSON.stringify(failure(error), null, 2) + "\n"); process.exitCode = 1; });
