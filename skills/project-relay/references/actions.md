# Action reference

Tool envelope: `{ "action": "projects.list", "params": {} }`.

All write actions need a stable UUID `request_id`. Use IDs and revisions returned by reads. Unknown fields are rejected. All strings and lists have bounds; messages including metadata fit within 16 KiB.

| Action | Required params | Optional params |
| --- | --- | --- |
| `projects.list` | none | `status` array (default active), `query`, `tags`, `limit`, `cursor` |
| `projects.add` | `request_id`, `name`, `repositories` array of `{url, role?}` | `status`, `description`, `aliases`, `tags`, `next_action`, `allow_shared_repositories` |
| `projects.update` | `request_id`, `project_id`, `expected_revision`, `patch` | Patch: `name`, `aliases`, `status`, `description`, `tags`, `repositories`, `next_action` |
| `project.open` | none inside a Git checkout | One of `project_id`, `repository_url`, `query`; `repo_id`, string `paths` array, `branch`, `task` |
| `messages.list` | `project_id` | `repo_ids`, `paths` scope array, `kinds`, `thread_id`, `unresolved_only`, `since_hub_commit`, `limit`, `cursor` |
| `messages.read` | `project_id`, `message_ids` (up to 4) | none |
| `messages.send` | `request_id`, `project_id`, `kind`, `title`, `body_markdown` | `repo_ids`, `paths` scope array, `task`, `branch`, `commit`, `reply_to`, `resolves`, `target_devices` |
| `messages.ack` | `request_id`, `project_id`, `message_ids` | none |
| `work.claim` | `request_id`, `project_id`, `task`, `branch`, `scopes` | `claim_id` and `expected_revision` together for an owned claim update |
| `work.release` | `request_id`, `project_id`, `claim_ids`, `outcome` (`done` or `released`) | `summary` |
| `work.recover` | `request_id`, `project_id`, `claims` array of `{claim_id, expected_revision}`, `reason` | none; requires user-directed recovery |
| `work.handoff` | `request_id`, `project_id`, `title`, `body_markdown` | `claim_ids`, `repo_ids`, `paths` scope array, `code_refs` array of `{repo_id, branch, commit?}` |
| `sync` | none | `request_ids` to reconcile or explicitly retry selected pending writes |
| `status` | none | none |

A scope is `{ "repo_id": "<id>", "path": "src/ui", "kind": "directory" }`. Paths are literal, relative, and use `/`. Files have kind `file`. `.` is a directory scope for the entire repository. No wildcard or parent traversal scopes.

Message kinds: `update`, `decision`, `question`, `blocker`, `reply`, `handoff`. A handoff sent with `messages.send` is informational; `work.handoff` performs code verification and optional atomic claim release.

Responses distinguish `fresh`, `cached`, `published`, `queued`, `uncertain`, `conflict`, and `error`. Use `freshness.source`, `observed_at`, and `hub_commit` to assess a read. A successful hub write contains a request ID and confirmed snapshot. `CLAIM_CONFLICT`, `STALE_PROJECT`, and `STALE_CLAIM` require rereading rather than blindly retrying the old decision.
