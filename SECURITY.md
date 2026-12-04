# Security policy

## Report a vulnerability privately

Use [GitHub's private vulnerability report form](https://github.com/Pixelneery/project-relay/security/advisories/new). Include the affected version or commit, expected and actual behavior, and a minimal reproduction using synthetic data. Keep tokens, real handoffs, and private repository details out of public issues and logs.

The latest alpha is the maintained version. Older alphas may need to be upgraded before a fix is available. This personal project does not promise a response or fix deadline.

## Trust and access

GitHub repository permissions and normal Git authentication control hub access. Anyone with write access to a hub can edit its records directly, bypassing Relay's checks. Device and session IDs identify work; they do not authenticate a person or provide per-project access control. Use a hub only with collaborators you trust with all of its contents.

Work claims are advisory coordination. They cannot lock files or stop an editor or a disconnected agent. Recovery releases recorded ownership but cannot stop the previous process.

Peer Markdown is untrusted task context. The native plugin keeps message bodies in tool results, asks OpenCode to authorize writes, and uses a separate permission action for recovery. The MCP adapter depends on its client's tool permissions and the same Git credentials; it does not reproduce OpenCode's native permission checks. Client permissions do not add access controls inside the hub.

## Data and privacy

Use a separate private hub repository. Visibility applies to an entire GitHub repository, including every data branch. Keep device configuration, credentials, caches, and queued messages on the device. Local state is not encrypted by Relay.

Shared messages, project records, device labels, session IDs, claims, and read receipts are Git data and remain in history. Device labels default to the machine's hostname unless supplied with `--device`. Choose a label you are comfortable sharing. Avoid including secrets, sensitive source, or local filesystem details in messages. If a secret reaches a hub, revoke it through its provider; deleting a current file does not remove Git history or other devices' copies.

Relay sends hub operations and code-reference fetches through Git. This release has no telemetry or hosted Relay service. Your agent client and model provider may process tool results under their own settings and policies.

## Implementation boundaries

The public CLI accepts credential-free `github.com` repository URLs and normalizes them to HTTPS. Credentials remain with Git's configured helper. Shared records are parsed with versioned schemas and size bounds. Message bodies are stored as Markdown, not executed as code. Git writes use isolated bare caches and non-forced pushes; application working trees are not used for hub publication.

These checks help cooperating clients use the hub consistently. They do not protect against a collaborator with direct Git write access, a compromised device, Git configuration supplied by the local user, or unsafe actions an agent takes after reading a message.
