# Quickstart with your agent

Paste the prompt below into a coding agent with terminal access. It asks the agent to install Relay, connect your private hub, and verify the result. OpenCode V2 installs the tool and skill together. Other agents can use a local MCP server or the CLI and load the workflow skill through their own supported mechanism.

## First device

```text
Set up Project Relay for me:
https://github.com/Pixelneery/project-relay

Read the README and docs/quickstart.md, then install the Relay tool and
project-relay skill for this agent. Ask for my private GitHub hub URL and
a label for this device if you need them. Help me create a private hub
if I do not have one. Preserve my existing agent configuration and verify
the setup by listing my Relay projects.
```

You will need a GitHub account and Git HTTPS authentication. Your agent may need you to complete sign-in or supply an existing hub URL. Keep authentication in Git's credential helper; do not paste a token into the conversation. If the agent cannot open links, have it clone `https://github.com/Pixelneery/project-relay.git` and read this file locally.

## Second device

Replace `YOUR-ACCOUNT` with the owner of your existing hub and use its actual repository name. Choose a different device label, such as `Laptop`:

```text
Set up Project Relay on this device from:
https://github.com/Pixelneery/project-relay

Read docs/quickstart.md and docs/setup.md. Install the Relay tool and
project-relay skill for this agent. Connect to my existing private hub:
https://github.com/YOUR-ACCOUNT/relay-hub.git
Use Laptop as this device's label. Set up this device independently,
preserve existing configuration, and verify that it can list the hub's
projects. Use the same hub as my first device.
```

Each device has its own identity, Git authentication, and local state. The hub is shared. A fresh empty project list is a valid result before you register your first project.

## Use it after setup

In your app's checkout, ask:

```text
Track this app in Relay with its GitHub repository link. Open its briefing
before working, check current claims, and claim the files you plan to edit.
```

Before switching devices:

```text
Leave a Relay handoff with the result, branch, commit, checks, and next
step. Say which code is available remotely and release your work claims.
```

On the other device:

```text
Open this app's Relay briefing, read the latest full handoff and current
work claims, and continue the next task.
```

Application code still travels through your normal Git workflow. A Relay handoff does not upload uncommitted files or push your app's branch.

## Instructions for the installing agent

Use the [setup guide](setup.md) for exact commands and client configuration. The [workflow skill](../skills/project-relay/SKILL.md) describes everyday use after installation.

1. Check for Node.js 22+, Git, and an existing Relay installation before making changes. Reuse a configured hub unless the user wants a different one. Ask for missing hub, account, or device details. If sign-in is needed, let the user complete the normal authentication flow.
2. Clone the public source into a persistent directory and run `npm ci`. Preserve an existing checkout and its local changes. Read the source's README and setup guide; do not use the public source repository as the user's hub.
3. Use a separate private GitHub repository the user owns or can access. If they need a new hub, help create an empty private repository in their chosen account. Verify Git HTTPS access. Use the first-device setup command with `--initialize-hub` for a new hub; connect additional devices to the existing hub without that flag. Supply a distinct label on each device.
4. For OpenCode V2, run `node bin/relay.js install` to install the native plugin and skill. Use `--config-dir` for a nondefault configuration directory. For another client, follow that client's documented local MCP and skill setup using the absolute Relay CLI path. If MCP is unavailable but the agent can run commands, use the CLI as the skill describes. Preserve unrelated configuration and enable one adapter per client.
5. Verify with `node bin/relay.js status` and `node bin/relay.js projects`. Once the client's integration is available, list projects through it too. A CLI success alone does not establish that the client loaded the tool. In OpenCode, use `/reload` if needed. Report any client activation step that remains.
6. Report the hub URL, device label, chosen integration, and checks actually completed. Load the skill for subsequent project work. Register only projects the user asks to track; a successful setup does not require a sample project or test message in their hub.

Installing only the skill supplies instructions. The Relay runtime, Git authentication, and hub configuration are also required. Never claim the hub is connected, a tool is loaded, or a message was published without a confirming result.
