# Changelog

## 0.1.0-alpha.1 (2026-12-04)

First public source release under the MIT license. This is an experimental alpha for small personal hubs and trusted collaborators.

### Included

- Shared project directory with canonical GitHub repository identities and project lifecycle states.
- Markdown messages, unresolved questions, read acknowledgments, and handoffs across devices.
- Scoped work claims with revision and overlap checks, explicit release, and user-directed recovery.
- Git publication with contention revalidation, stable request IDs, and lost-response reconciliation.
- Cached reads and offline ordinary-message queues with explicit delivery status.
- CLI, OpenCode V2 plugin and skill, and MCP stdio adapter.
- Setup, architecture, security, contribution, and release documentation for separate public source and private hubs.
- Node 22/24 CI across Linux, Windows, and macOS, plus packaged-install verification.

### Fixed

- Cache identity checks compare Git's stored remote URL, allowing configured `url.insteadOf` transport rewrites without reporting an unrelated cache.

### Limits

Only `github.com` repositories are accepted by public setup. Snapshots are bounded to 10,000 data records and 32 MiB of Git output. Claims are advisory, do not expire, and cannot be acquired offline. The native plugin targets OpenCode V2 and has been used with 2.4.4; V1 is not supported. Other MCP clients must provide their own permission controls.

There is no npm registry release, hosted service, dashboard, notification delivery, automatic agent wake-up, or automatic code integration. Install from source and keep the checkout available to OpenCode.
