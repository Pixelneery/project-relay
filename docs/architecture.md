# Architecture and tradeoffs

Relay carries project context between agent sessions and devices. The application repositories remain where they are. A separate GitHub hub stores project records, Markdown messages, claims, and receipts. Each device runs the same core through a CLI, OpenCode V2 plugin, or MCP adapter.

## Source layout

| Path | Responsibility |
| --- | --- |
| `bin/relay.js` | Setup, installation, and CLI action dispatch. |
| `src/opencode.js` | Native tool registration, write permissions, and the project-context reminder. |
| `src/mcp.js` | Local stdio adapter and action schema resource. |
| `src/relay.js` | Project selection, queries, action validation, claims, handoffs, and offline reconciliation. |
| `src/store.js` | Isolated Git cache, snapshots, non-forced publication, and outbox persistence. |
| `src/records.js` | Versioned record parsing, Markdown metadata, and generated directory. |
| `src/schema.js` | Action inputs and record schemas. |
| `skills/project-relay/` | Agent workflow, action reference, and handoff template. |
| `test/` | Core, adapter, and CLI checks with disposable remotes and isolated state. |

## Data placement

```text
Public source repository         Your private hub repository
  src/                            relay-data branch:
  bin/                              relay-schema.json
  skills/                           PROJECTS.md
  docs/                             projects/<id>/project.json
  test/                             projects/<id>/messages/<request-id>.md
                                    projects/<id>/claims/<claim-id>.json
                                    receipts/<device-id>/<project-id>.json

Each device's local Relay state
  config.json
  cache/
  outbox/
```

`project.json` is the authoritative project directory entry. `PROJECTS.md` is generated after writes and offers a browsable index on GitHub. Messages have immutable Markdown bodies and YAML metadata. Device configuration, local checkout information, Git caches, and queued operations stay local. Git's credential setup handles authentication.

## A write under contention

```mermaid
flowchart TD
    Request["Action + stable request ID"] --> Fetch["Fetch the current hub snapshot"]
    Fetch --> Replay{"Request already published?"}
    Replay -->|yes| Result["Return the stored result"]
    Replay -->|no| Validate["Check revisions, ownership, and scope overlap"]
    Validate --> Commit["Build a commit with a temporary index"]
    Commit --> Push["Push without force"]
    Push -->|accepted| Result
    Push -->|another writer advanced the hub| Fetch
    Push -->|response lost| Reconcile["Fetch and look for the original request ID"]
    Reconcile --> Result
```

A commit has the fetched hub snapshot as its parent. A competing writer's successful push makes the old parent stale. Relay fetches again, rebuilds the operation against the new state, and retries up to three times. It does not merge old claim decisions. Record revisions reject stale project and claim edits even when a Git retry could otherwise succeed.

A stable request ID and canonical payload-and-actor hash identify a retry. A duplicate returns its stored result; reusing the ID with different content fails. After a lost push response, Relay looks for the event before retrying. If it cannot confirm the outcome, it records an uncertain operation for reconciliation. The [protocol](protocol.md) describes the exact rules.

## Work ownership and handoffs

A claim belongs to a device and invoking session and covers literal repository-relative files or directory subtrees. Repository URLs map to canonical identities, so scope overlap is checked even when two projects share one repository. Path comparison is conservative for case-insensitive devices.

Claims are advisory coordination for agents following the workflow. They cannot stop an editor or disconnected agent. They require explicit release or user-directed recovery and never expire automatically. Recovery uses the current claim revision and records a reason.

A handoff can publish its Markdown message and release the owner's claims in one hub commit. Supplied code references are checked by fetching the named project branch or tag into an isolated temporary object store and testing commit reachability. Verification failures remain unverified. The handoff does not push application code or transfer uncommitted files.

## Why Git

Git supplies history, authentication through existing credentials, ordinary file inspection, and a push that rejects stale ancestry. A hub can be read on GitHub or backed up with standard Git tools. The tradeoff is a fetch-and-parse snapshot rather than a streaming database. Bounds on record count and Git output keep this implementation aimed at small hubs; historical messages and accumulated receipts need to be considered when planning long-term use.

The software and hub repositories are separate because visibility is a repository property. A private branch does not exist inside a public GitHub repository. All trusted hub collaborators can read its records and bypass Relay's checks using Git directly.

## Context and permissions

The native plugin adds a short workflow reminder and returns peer messages as tool results. It does not schedule model turns or execute incoming requests. Writes pass through OpenCode's permission API, with recovery using its own action. The MCP adapter leaves tool authorization to the client. Neither session IDs nor device IDs are access credentials. See [SECURITY.md](../SECURITY.md) for the full trust boundary.

## Verification boundaries

Core tests use separate device caches and disposable local bare remotes. They exercise races, retries, lost responses, stale revisions, offline work, recovery, and unchanged application checkout state. CLI tests use real subprocesses with Git URL rewriting into a disposable local hub, so they cannot publish to GitHub. Adapter tests cover MCP transport, native registration, and permission denial. Package verification installs the actual tarball before checking entrypoints and installation.

CI covers Node 22 and 24 on Linux, Windows, and macOS. Native host compatibility also needs manual checks when adopting a new OpenCode API; stub-based adapter tests do not replace loading the plugin in the real host. No performance benchmark or availability guarantee is claimed for this alpha.
