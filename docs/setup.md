# Setup and maintenance

For an agent-assisted installation, use the [copy-and-paste quickstart](quickstart.md). This guide contains the manual commands and maintenance details.

## Requirements and compatibility

- Node.js 22 or later and Git. CI covers Node 22 and 24 on Linux, Windows, and macOS.
- A private GitHub repository for the hub, with Git HTTPS credentials that can read and push it on every device.
- OpenCode V2 for the native plugin. The integration has been used with OpenCode 2.4.4 and targets the V2 plugin API. OpenCode V1 is not supported.

The CLI and MCP stdio adapter do not require OpenCode. MCP client integration beyond OpenCode depends on that client's local-server configuration and permission model. Relay exposes classic MCP via the JavaScript MCP SDK; the OpenCode installer selects `protocol: "legacy"` to avoid an unnecessary protocol probe.

## Create your private hub

Create an empty private repository on GitHub, for example `YOUR-ACCOUNT/relay-hub`. Grant access to each collaborator who will use it. All collaborators can access all projects in that hub. The public `Pixelneery/project-relay` repository is the software source, not a shared hub for users.

Keep the source repository and hub separate. Branches do not have independent visibility. Forking the public source is useful for contributing; it does not create a private place for your handoffs.

Authenticate Git on each device. If you use GitHub CLI, its interactive setup can configure the credential helper:

```sh
gh auth login
gh auth setup-git
git ls-remote https://github.com/YOUR-ACCOUNT/relay-hub.git
```

Use your own hub URL. Relay normalizes accepted GitHub URLs to HTTPS and disables interactive Git credential prompts, so configure credentials before setup. An SSH key alone does not configure HTTPS authentication. Never embed a token in the URL.

## First device

Choose a checkout location you will keep. OpenCode's plugin configuration points at this directory.

```sh
git clone https://github.com/Pixelneery/project-relay.git
cd project-relay
npm ci
node bin/relay.js setup --hub https://github.com/YOUR-ACCOUNT/relay-hub.git --device Desktop --initialize-hub
node bin/relay.js install
node bin/relay.js status
```

`--initialize-hub` creates the `relay-data` branch with an empty directory. Setup reads an existing valid branch without replacing it. Use `--branch <name>` if your hub uses another branch. Initialization and normal publication use non-forced pushes and preserve history.

Supply a device label you want visible in shared records. Without `--device`, the label defaults to the hostname. The generated device ID persists when you rerun setup with the same Relay state directory.

## Additional devices

Clone the software and run `npm ci` on each device. Connect to the existing hub with a different label:

```sh
node bin/relay.js setup --hub https://github.com/YOUR-ACCOUNT/relay-hub.git --device Laptop
node bin/relay.js install
node bin/relay.js projects
```

Configure each device independently. Copying a state directory would also copy its device identity, cache, and outbox.

## Register a project

Ask your OpenCode agent to register the app and its real GitHub repository URL, or save an input file such as `new-project.json`:

```json
{
  "name": "My App",
  "repositories": [
    { "url": "https://github.com/YOUR-ACCOUNT/YOUR-APP", "role": "app" }
  ],
  "status": "active",
  "next_action": "Choose the first implementation task."
}
```

Replace the example URL before calling:

```sh
node bin/relay.js call projects.add --file new-project.json
node bin/relay.js open "My App"
```

Inside the app's checkout, `project.open` can match `remote.origin.url` to the registered repository. Different local directory names do not affect matching. `relay call` generates a request ID for a new write when omitted. Keep the returned ID for retries. CLI claims spanning commands should use the same explicit `--session <label>`; OpenCode agents use their session IDs automatically.

## OpenCode configuration

By default the installer uses `~/.config/opencode` on every platform. For another location, supply its directory:

```sh
node bin/relay.js install --config-dir /path/to/opencode-config
```

It edits `opencode.jsonc` when present, otherwise `opencode.json`, preserving unrelated settings and JSONC comments. Changed configuration is backed up beside the original. The skill is copied to `skills/project-relay` inside that directory. An unrelated skill at that path is rejected rather than overwritten.

OpenCode watches its configuration. Use `/reload` to force a reload if needed. The tool is named `project_relay`. Native writes request the `project_relay_write` permission, and work recovery requests `project_relay_recover`; OpenCode applies your permission rules.

## MCP alternative

Choose either the native plugin or MCP for one installation. To install through OpenCode's MCP configuration:

```sh
node bin/relay.js install --mode mcp
```

This creates a local `mcp.servers.relay` definition. If switching adapters, remove the previous plugin entry or MCP server definition first. Installing the other mode does not remove it automatically.

For other clients, configure a local stdio command using the absolute Node executable and Relay CLI path. A typical client definition is:

```json
{
  "mcpServers": {
    "relay": {
      "command": "node",
      "args": ["/absolute/path/to/project-relay/bin/relay.js", "mcp"]
    }
  }
}
```

The surrounding configuration shape varies by client. Use your client's documentation and permission controls. Install or expose the [`project-relay` skill](../skills/project-relay/SKILL.md) through that client's skill mechanism. The server offers `project_relay` and the `relay://actions` schema resource.

After setup, `npm run smoke` starts the MCP adapter and reads the project list from your configured hub. It publishes no messages or claims, but prints project names and repository links. Review the output before sharing it.

## Device state and offline operation

Relay stores state in `%LOCALAPPDATA%/project-relay` on Windows and `$XDG_STATE_HOME/project-relay` (or `~/.local/state/project-relay`) elsewhere. `PROJECT_RELAY_HOME` or CLI `--home` overrides that location. The native plugin inherits the environment of the OpenCode server; an environment change in a separate terminal does not change an already running server's environment.

Cached reads include their observation time. Ordinary messages can queue when offline, but queued means not delivered. `node bin/relay.js sync` refreshes the snapshot and publishes eligible queued messages. Claims cannot be acquired offline. A handoff that releases claims stays a draft until selected for an explicit retry. See the [protocol](protocol.md) and [action reference](../skills/project-relay/references/actions.md) before reconciling uncertain writes or recovering work.

## Update

Read the changelog and keep any local source changes on your own branch. Fetch releases and select the version you want:

```sh
git fetch --tags origin
git switch --detach v0.1.0-alpha.1
npm ci
node bin/relay.js install
```

Replace the tag when a newer release is available. Reinstall with `--mode mcp` or `--config-dir` if that is how you installed originally. The plugin path remains valid when updating the same checkout, and rerunning install refreshes the copied skill. Alpha protocol changes will be called out in release notes; back up the hub and local state before adopting one.

If moving the checkout, remove its previous OpenCode plugin entry or MCP definition and install from the new location. Otherwise OpenCode may load the old path as well.

## Uninstall

1. Remove this checkout's entry from the OpenCode `plugins` array, or remove only `mcp.servers.relay` if you chose MCP. Preserve unrelated configuration. Other clients require removing their Relay server definition too.
2. Remove the installed `skills/project-relay` directory only after confirming it belongs to Relay. Its `.relay-installed` marker contains `pixelneery/project-relay` (older personal installations used `pixelneery/relay`).
3. After the integration has been removed, the source checkout can be deleted. Local state and the remote hub are retained independently. Back them up before any deliberate deletion; an outbox may contain messages that have never been published.

There is no `relay uninstall` command in this alpha. Configuration backups are available beside the edited config, but replacing a whole config with a backup could discard unrelated changes made since installation.

## Troubleshooting

| Result | Next step |
| --- | --- |
| `NOT_CONFIGURED` | Run setup against your own hub with the same state directory or environment used by the integration. |
| `HUB_BRANCH_MISSING` | Check the hub URL and branch. Use `--initialize-hub` on the first device for a new hub. |
| Git authentication failure | Verify HTTPS access with `git ls-remote`, and configure a credential helper outside Relay. |
| `EXISTING_SKILL` or `EXISTING_INSTALL` | Inspect the existing skill or MCP definition before choosing another config directory or removing your previous installation. |
| `CLAIM_CONFLICT` or `STALE_CLAIM` | Open a fresh briefing. Coordinate with the owner; only recover abandoned work when the user directs it. |
| `queued` or `uncertain` | Keep the original request ID and use sync to reconcile. Treat publication as unconfirmed until the response says it was published. |
