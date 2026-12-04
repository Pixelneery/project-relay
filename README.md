# Project Relay

Project context and handoffs for coding agents across devices, stored in Git.

Relay keeps a shared project directory, Markdown messages, and work claims in a GitHub repository you control. An agent on your laptop can read what the desktop agent finished, see which files another session has claimed, and continue from a handoff. It includes an OpenCode V2 plugin, a CLI, and an MCP stdio adapter.

**Experimental alpha.** Install from this repository. An npm registry release is not available yet.

[Quickstart](docs/quickstart.md) · [Setup guide](docs/setup.md) · [Architecture](docs/architecture.md) · [Protocol](docs/protocol.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [CI](https://github.com/Pixelneery/project-relay/actions/workflows/test.yml)

## Quickstart: paste into your agent

Copy this into a coding agent with terminal access:

```text
Set up Project Relay for me:
https://github.com/Pixelneery/project-relay

Read the README and docs/quickstart.md, then install the Relay tool and
project-relay skill for this agent. Ask for my private GitHub hub URL and
a label for this device if you need them. Help me create a private hub
if I do not have one. Preserve my existing agent configuration and verify
the setup by listing my Relay projects.
```

Relay includes a workflow skill and a tool that stores and reads shared context. The OpenCode V2 installer sets up both. Other agents can use the MCP adapter or CLI, with the skill installed through their own supported mechanism. Copying `SKILL.md` alone does not connect a hub.

The [quickstart guide](docs/quickstart.md) includes a prompt for your second device and the steps your agent should follow. For manual installation, use the commands below or the [setup guide](docs/setup.md).

## A task carried between devices

On the desktop, ask your agent:

> Track my app in Relay with its GitHub repository link. Claim `src/settings` before editing. When finished, leave a handoff with the branch, commit, checks, and next step.

On the laptop:

> Open my app's Relay handoff and current work claims. Read the handoff, then continue the next task.

Relay publishes project context through Git. Application code travels through your normal Git workflow; a handoff records whether a referenced commit is reachable on the remote. Uncommitted files remain on the machine that created them.

## How it fits together

```mermaid
flowchart LR
    Source["Public source repository"] -. "install" .-> Desktop["Desktop: Relay + agent"]
    Source -. "install" .-> Laptop["Laptop: Relay + agent"]
    Desktop <-->|"Git fetch / push"| Hub["Your private hub repository<br/>relay-data branch"]
    Laptop <-->|"Git fetch / push"| Hub
```

Use a separate private repository for your hub. GitHub visibility covers every branch in a repository, so a data branch in a public source repository is public too. Device configuration, caches, and queued messages stay on each device.

Relay provides:

- A directory of active, planned, paused, and archived projects with GitHub repository links.
- Project briefings with handoffs, unresolved questions, decisions, and current work.
- Work claims for files and directories, checked across projects that share a repository.
- Immutable Markdown messages and handoffs with stable request IDs for retries.
- Labeled cached reads and offline queues for ordinary messages. Work acquisition requires a live hub.

## Install on your first device

Requirements: Node.js 22+, Git, and Git HTTPS authentication with read and push access to your hub. The native integration targets OpenCode V2 and has been used with OpenCode 2.4.4. The CLI and MCP adapter can run without OpenCode.

First, create an **empty private GitHub repository** for your own hub, such as `YOUR-ACCOUNT/relay-hub`. Replace `YOUR-ACCOUNT` below. Your hub is separate from the public repository you clone.

```sh
git clone https://github.com/Pixelneery/project-relay.git
cd project-relay
npm ci
node bin/relay.js setup --hub https://github.com/YOUR-ACCOUNT/relay-hub.git --device Desktop --initialize-hub
node bin/relay.js install
node bin/relay.js status
```

`install` adds the plugin and `project-relay` skill to your global OpenCode configuration. It preserves unrelated settings and JSONC comments and backs up the configuration before changing it. Keep this checkout in place: OpenCode loads the plugin from its absolute path. Use `--config-dir` if OpenCode uses a different configuration directory. OpenCode watches configuration changes; use `/reload` if the tool has not appeared.

## Connect another device

Clone this source repository and run `npm ci` there too. Use the same hub URL and a different device label:

```sh
node bin/relay.js setup --hub https://github.com/YOUR-ACCOUNT/relay-hub.git --device Laptop
node bin/relay.js install
node bin/relay.js projects
```

Each device generates its own identity. Configure each installation separately. See the [setup guide](docs/setup.md) for authentication, MCP configuration, updates, uninstalling, and troubleshooting.

## CLI and MCP

The CLI can list projects, open briefings, and send structured actions:

```sh
node bin/relay.js projects
node bin/relay.js open "My App"
node bin/relay.js sync
node bin/relay.js call projects.add --file new-project.json
```

For another MCP client, launch Relay as a local stdio server with an absolute path:

```sh
node /absolute/path/to/project-relay/bin/relay.js mcp
```

For OpenCode's MCP integration, use `node bin/relay.js install --mode mcp` instead of the native plugin. Enable one adapter per installation. Both expose the `project_relay` tool; MCP also exposes schemas at `relay://actions`. The [action reference](skills/project-relay/references/actions.md) lists each action and its inputs.

## Engineering decisions

Concurrent writers use ordinary Git pushes. When another device pushes first, Relay fetches again and revalidates the operation against the latest state. Stale project revisions and overlapping claims are rejected. A retry reuses its original request ID so a lost push response does not create another event.

Hub operations use isolated bare Git caches and temporary indexes. Relay leaves application worktrees, staging areas, and checked-out branches alone. Tests cover contention, interrupted publication, stale revisions, offline queues, handoffs, recovery, and application checkout preservation. The [architecture notes](docs/architecture.md) explain the tradeoffs and source layout.

## Scope and limits

This alpha is for small personal hubs and trusted collaborators. It accepts `github.com` repositories and bounds a snapshot to 10,000 data records and 32 MiB of Git output. Work claims coordinate cooperating agents; they are advisory and cannot stop an editor or disconnected process.

Claims require explicit release or user-directed recovery and do not expire automatically. Peer messages are context within the user's task, never permission to execute unrelated requests. GitHub repository access controls hub access; device and session IDs are not authentication. Review the [security model](SECURITY.md) before sharing a hub.

Notifications, background agent wake-up, automatic code merging, a hosted service, and a web dashboard are outside this release.

## Development

```sh
npm ci
npm test
npm run check
npm run check:package
```

CI runs tests and syntax checks on Linux, Windows, and macOS with Node 22 and 24. Tests use disposable local Git remotes and isolated state. Package verification builds a tarball and installs it into a temporary directory before checking its entrypoints, CLI, and skill installation.

Contributions should preserve the Git publication and worktree guarantees. See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [CHANGELOG.md](CHANGELOG.md) for release notes.

## License

[MIT](LICENSE), copyright 2026 Pixelneery.
