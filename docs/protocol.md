# Relay protocol 1

Install the software from the public source repository and store shared state in a separate user-owned hub repository. Initialization creates a dedicated root commit on the configured hub branch and never changes the software branch or an application's checkout. The protocol can use a data branch alongside source, but branches share repository visibility, so public source and private data require separate repositories.

## Publication

Each device uses an isolated bare Git cache. A cross-process local lock serializes writers using that cache. The tool:

1. Fetches the hub branch and records snapshot `H`.
2. Parses bounded, versioned project, message, and claim records.
3. Finds duplicate request IDs and checks their canonical request-and-actor hash.
4. Recomputes the operation, checking ownership, expected record revisions, and all overlapping work scopes.
5. Creates an immutable Markdown event and the required source-record changes.
6. Regenerates `PROJECTS.md` and creates a commit whose sole parent is `H`, using a temporary index.
7. Publishes with a non-forced push to the explicit configured branch.
8. If another writer advanced the hub, fetches and repeats validation, up to three attempts.

No automatic merge replaces validation. A rejected registry revision returns `STALE_PROJECT`; a changed or released claim returns `STALE_CLAIM`. One repository URL maps to one repository identity across projects. Force-pushed or unrelated cursor histories require a fresh briefing rather than silently trusting an old cursor.

## Idempotency and uncertainty

Remote mutations use UUID request IDs. Published events store the operation, payload hash, actor, and result. A repeated identical request returns the stored result; reuse with different content fails. Session identity is correlation information, not authentication.

A push may succeed even when its response is lost. The tool refetches and checks the request ID before reporting a result. If it cannot reconcile the outcome, the local outbox records an uncertain operation. Sync reconciles uncertain operations before any new attempt. It does not silently retry an unconfirmed work acquisition.

Ordinary offline messages retain request IDs in the outbox and are validated again on reconnect. Claim-releasing handoffs are drafts unless explicitly selected for retry. Pending operations are scoped to the configured hub URL and branch so changing hubs cannot accidentally publish old notes elsewhere.

## Message and ordering rules

Messages are immutable Markdown with strict YAML core-schema frontmatter. Aliases and executable tags are unsupported. The entire record is limited to 16 KiB. Publication order comes from hub commit ancestry, not device clocks. UTC timestamps are descriptive. Paging cursors bind to a specific snapshot and query.

Read receipts explicitly acknowledge message IDs. They do not complete work or resolve threads. A new session receives unresolved actionable questions and blockers and the latest handoff even if an older session acknowledged them. The originating device explicitly resolves its questions or blockers through a new message.

Message bodies remain normal tool-result content. The OpenCode plugin's persistent instruction is only a short workflow reminder; it does not promote peer text into system instructions or automatically run remote requests.

## Claims

Claims hold exact files or directory subtrees under canonical repository IDs. `.` means the whole repository. Parent traversal, absolute paths, and wildcard expressions are rejected. Case-insensitive overlap detection is conservative across devices.

The device and invoking session own a claim. A handoff and the release of its specified claims publish in one commit. Abandoned claims require explicit user-directed recovery with current revisions; recovery releases ownership but does not acquire the next worker's claim. Claims do not expire automatically and cannot physically stop disconnected workers.

## Code references and local data

Code verification fetches the specified project branch or tag into a disposable isolated object store and checks that the supplied commit is reachable. It does not modify the application's worktree, index, branches, or remotes. Verification failures remain unverified; a model cannot supply its own successful verification assertion.

Normal Git authentication grants hub access. Device IDs and session IDs are not access credentials. Configuration, checkout-specific details, caches, and queued messages stay on each device. GitHub host URLs are normalized without credentials; repository renames that alter identity need deliberate reconciliation rather than guessed redirection.
