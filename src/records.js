import { parseDocument, stringify } from "yaml";
import { projectSchema, claimSchema } from "./schema.js";
import { RelayError, requireThat } from "./errors.js";
import { cell, repositoryUrl } from "./util.js";

export function encodeMessage(metadata, body = "") {
  const text = `---\n${stringify(metadata, { lineWidth: 0, aliasDuplicateObjects: false })}---\n\n${body.replace(/\r\n/g, "\n")}\n`;
  requireThat(Buffer.byteLength(text) <= 16 * 1024, "MESSAGE_TOO_LARGE", "The complete message, including metadata, must fit in 16 KiB.");
  return text;
}

export function decodeMessage(text) {
  requireThat(Buffer.byteLength(text) <= 16 * 1024 && text.startsWith("---\n"), "INVALID_HUB", "A hub message has invalid frontmatter or exceeds 16 KiB.");
  const end = text.indexOf("\n---\n", 4);
  requireThat(end !== -1, "INVALID_HUB", "Message frontmatter is not closed.");
  const doc = parseDocument(text.slice(4, end), { schema: "core", uniqueKeys: true, strict: true });
  requireThat(!doc.errors.length && !doc.warnings.length, "INVALID_HUB", "A hub message contains invalid or unsupported YAML.");
  const meta = doc.toJS({ maxAliasCount: 0 });
  requireThat(meta?.schema_version === 1 && typeof meta.request_id === "string" && typeof meta.payload_hash === "string" && meta.actor && typeof meta.project_id === "string", "UNSUPPORTED_SCHEMA", "Unsupported message metadata.");
  return { ...meta, body_markdown: text.slice(end + 5).replace(/^\n/, ""), markdown: text };
}

export function snapshot(files, commit) {
  const version = files.get("relay-schema.json");
  requireThat(version, "HUB_NOT_INITIALIZED", "This branch is not a Relay hub. Run setup with --initialize-hub on a dedicated branch.");
  let header;
  try { header = JSON.parse(version.text); } catch { throw new RelayError("INVALID_HUB", "Invalid relay-schema.json."); }
  requireThat(header.schema_version === 1, "UNSUPPORTED_SCHEMA", "This hub uses an unsupported schema version.");
  const projects = [], claims = [], messages = [], events = new Map();
  for (const [file, blob] of files) {
    let match;
    try {
      if ((match = /^projects\/([\w-]+)\/project\.json$/.exec(file))) {
        const record = projectSchema.parse(JSON.parse(blob.text));
        requireThat(record.id === match[1], "INVALID_HUB", "Project IDs must match their directory.");
        projects.push({ ...record, revision: blob.oid, file });
      } else if ((match = /^projects\/([\w-]+)\/claims\/([\w-]+)\.json$/.exec(file))) {
        const record = claimSchema.parse(JSON.parse(blob.text));
        requireThat(record.project_id === match[1] && record.id === match[2], "INVALID_HUB", "Claim IDs must match their path.");
        claims.push({ ...record, revision: blob.oid, file });
      } else if ((match = /^projects\/([\w-]+)\/messages\/([\w-]+)\.md$/.exec(file))) {
        const record = decodeMessage(blob.text);
        requireThat(record.project_id === match[1] && record.request_id === match[2] && !events.has(record.request_id), "INVALID_HUB", "Event IDs must be unique and match their paths.");
        const event = { ...record, file, order: blob.order || 0 };
        events.set(record.request_id, event);
        if (record.kind !== "event") messages.push(event);
      }
    } catch (error) {
      if (error instanceof RelayError) throw error;
      throw new RelayError("INVALID_HUB", `Invalid shared record: ${file}`, {}, { cause: error });
    }
  }
  const repoById = new Map(), repoByIdentity = new Map();
  for (const project of projects) {
    for (const repo of project.repositories) {
      const identity = repositoryUrl(repo.url).identity;
      requireThat(!repoById.has(repo.id) || repositoryUrl(repoById.get(repo.id).url).identity === identity, "INVALID_HUB", "A repository ID has inconsistent URLs across projects.");
      requireThat(!repoByIdentity.has(identity) || repoByIdentity.get(identity).id === repo.id, "INVALID_HUB", "One repository has multiple shared identities.");
      repoById.set(repo.id, repo); repoByIdentity.set(identity, repo);
    }
  }
  return { files, commit, projects, claims, messages, events, repoById, repoByIdentity };
}

export function unresolvedMessages(state, projectId) {
  const resolved = new Set(state.messages.flatMap((message) => message.resolves || []));
  return state.messages.filter((message) => message.project_id === projectId && ["question", "blocker"].includes(message.kind) && !resolved.has(message.request_id));
}

export function projectBoard(state) {
  const rows = [...state.projects].filter((project) => project.status === "active").sort((a, b) => a.name.localeCompare(b.name)).map((project) => {
    const work = state.claims.filter((claim) => claim.project_id === project.id && claim.state === "active").map((claim) => `${cell(claim.actor.device_label)}: ${cell(claim.task)} (${cell(claim.branch)})`).join("; ") || "No open work claims";
    const latest = [...state.events.values()].filter((event) => event.project_id === project.id).sort((a, b) => b.order - a.order || b.request_id.localeCompare(a.request_id))[0];
    const activity = latest ? `[${cell(latest.title)}](projects/${project.id}/messages/${latest.request_id}.md) · ${cell(latest.created_at)}` : "No messages yet";
    return `| [${cell(project.name)}](projects/${project.id}/project.json) | ${project.status} | ${project.repositories.map((repo) => `[${cell(repo.role || repositoryUrl(repo.url).identity)}](${repo.url})`).join(", ")} | ${work} | ${cell(project.next_action)} | ${activity} |`;
  });
  return `# Active projects\n\nGenerated by Project Relay. Use the tool to update project records. Local checkout paths stay on each device.\n\n| Project | Status | Repositories | Current work | Next action | Latest shared activity |\n| --- | --- | --- | --- | --- | --- |\n${rows.length ? rows.join("\n") : "| No active projects yet | | | | | |"}\n\nPlanned, paused, and archived projects remain available through \`projects.list\` status filters. Work claims coordinate agents; they are not filesystem locks.\n`;
}
