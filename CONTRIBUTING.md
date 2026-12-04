# Contributing to Project Relay

Relay is an experimental tool for carrying project context between coding sessions and devices. Bug reports, clearer examples, and fixes to installation or reliability are useful contributions. Discuss large features in an issue before implementing them. Keep discussions respectful and focused on the work.

## Run locally

Fork the public repository, clone your fork, and create a branch for your change. Use Node.js 22 or later and ESM.

```sh
npm ci
npm test
npm run check
```

Run `npm run check:package` when changing dependencies, package contents, entrypoints, the installer, or release metadata. It creates a tarball and installs it into an isolated temporary directory. It needs npm registry access for dependencies.

Tests use disposable local bare Git remotes and separate device state. Keep new tests isolated too. Do not point tests at a real hub, copy real messages into fixtures, or change your global OpenCode configuration to exercise the installer. `npm run smoke` is a separate read-only check against your configured hub; its output includes project names and repository links and should be reviewed before sharing.

## Invariants to preserve

- The public repository contains source, docs, skills, and synthetic tests. User hubs, device configuration, credentials, local paths, caches, and outboxes stay out of every branch and commit.
- Publish through non-forced Git pushes. On contention, fetch the latest snapshot and revalidate revisions, ownership, and overlapping scopes before trying again.
- A retry preserves its request ID. A queued or uncertain operation is not confirmed delivered.
- Hub writes and code verification leave application worktrees, indexes, branches, and remotes untouched.
- Peer messages stay ordinary context. They must not become system instructions or trigger automatic execution.
- Work recovery requires user direction. Device IDs and session IDs must not be treated as access credentials.

The [architecture](docs/architecture.md) and [protocol](docs/protocol.md) explain these choices. Read `AGENTS.md` when contributing with an agent.

## Report a bug

Use the bug-report issue form with the Relay version or commit, operating system, Node and Git versions, integration mode, and a minimal reproduction. Replace private repository names and paths with placeholders. Report security vulnerabilities through [SECURITY.md](SECURITY.md), rather than a public issue.

## Send a pull request

Describe the concrete problem, the resulting behavior, and the checks you ran. Include a regression test when it demonstrates a meaningful failure. Update documentation when behavior or setup changes. Keep unrelated cleanup separate and preserve user configuration and existing checkout state.

Contributions are provided under the project's [MIT license](LICENSE). Release maintainers should follow [the release procedure](docs/releasing.md).
