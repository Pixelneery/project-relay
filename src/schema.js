import { z } from "zod";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const requestId = z.uuid();
const revision = z.string().regex(/^[a-f0-9]{40}$/);
const shortText = z.string().trim().min(1).max(200);
const title = z.string().trim().min(1).max(180).refine((value) => !/[\r\n\0]/.test(value), "Use a single line.");
const repository = z.strictObject({ id: id.optional(), url: z.string().max(500), role: shortText.optional() });
const statuses = z.enum(["active", "planned", "paused", "archived"]);
export const scopeSchema = z.strictObject({ repo_id: id, path: z.string().min(1).max(400), kind: z.enum(["file", "directory"]) });
const scopes = z.array(scopeSchema).min(1).max(32);
const optionalScopes = z.array(scopeSchema).max(32).optional();
const branch = z.string().min(1).max(200).refine((value) => !/[\0\r\n]/.test(value));
const body = z.string().max(12000);
const messageKind = z.enum(["update", "decision", "question", "blocker", "reply", "handoff"]);
const mutation = { request_id: requestId, project_id: id };
const paging = { limit: z.number().int().min(1).max(100).default(20), cursor: z.string().max(2000).optional() };
const projectFields = {
  name: title,
  aliases: z.array(shortText).max(20),
  status: statuses,
  description: z.string().max(2000).nullable(),
  tags: z.array(shortText).max(20),
  repositories: z.array(repository).min(1).max(10),
  next_action: z.string().max(1000).nullable(),
};

export const actions = {
  "projects.list": z.strictObject({ status: z.array(statuses).min(1).default(["active"]), query: z.string().max(500).optional(), tags: z.array(shortText).optional(), ...paging }),
  "projects.add": z.strictObject({ request_id: requestId, name: title, repositories: projectFields.repositories, status: statuses.default("active"), aliases: projectFields.aliases.default([]), description: projectFields.description.default(null), tags: projectFields.tags.default([]), next_action: projectFields.next_action.default(null), allow_shared_repositories: z.boolean().default(false) }),
  "projects.update": z.strictObject({ ...mutation, expected_revision: revision, patch: z.strictObject(Object.fromEntries(Object.entries(projectFields).map(([key, schema]) => [key, schema.optional()]))).refine((value) => Object.keys(value).length > 0, "Supply a nonempty patch.") }),
  "project.open": z.strictObject({ project_id: id.optional(), repository_url: z.string().max(500).optional(), query: shortText.optional(), repo_id: id.optional(), paths: z.array(z.string().max(400)).max(32).optional(), branch: branch.optional(), task: shortText.optional() }).refine((value) => [value.project_id, value.repository_url, value.query].filter(Boolean).length <= 1, "Use at most one project selector."),
  "messages.list": z.strictObject({ project_id: id, repo_ids: z.array(id).max(10).optional(), paths: optionalScopes, kinds: z.array(messageKind).optional(), thread_id: requestId.optional(), unresolved_only: z.boolean().default(false), since_hub_commit: revision.optional(), ...paging }),
  "messages.read": z.strictObject({ project_id: id, message_ids: z.array(requestId).min(1).max(4) }),
  "messages.send": z.strictObject({ ...mutation, kind: messageKind, title, body_markdown: body, repo_ids: z.array(id).max(10).optional(), paths: optionalScopes, task: shortText.optional(), branch: branch.optional(), commit: revision.optional(), reply_to: requestId.optional(), resolves: z.array(requestId).max(20).optional(), target_devices: z.array(id).max(20).optional() }),
  "messages.ack": z.strictObject({ ...mutation, message_ids: z.array(requestId).min(1).max(100) }),
  "work.claim": z.strictObject({ ...mutation, task: shortText, branch, scopes, claim_id: id.optional(), expected_revision: revision.optional() }).refine((value) => Boolean(value.claim_id) === Boolean(value.expected_revision), "Claim updates need both claim_id and expected_revision."),
  "work.release": z.strictObject({ ...mutation, claim_ids: z.array(id).min(1).max(20), outcome: z.enum(["done", "released"]), summary: z.string().max(2000).optional() }),
  "work.recover": z.strictObject({ ...mutation, claims: z.array(z.strictObject({ claim_id: id, expected_revision: revision })).min(1).max(20), reason: z.string().trim().min(10).max(2000) }),
  "work.handoff": z.strictObject({ ...mutation, title, body_markdown: body, claim_ids: z.array(id).max(20).default([]), repo_ids: z.array(id).max(10).optional(), paths: optionalScopes, code_refs: z.array(z.strictObject({ repo_id: id, branch, commit: revision.optional() })).max(10).default([]) }),
  sync: z.strictObject({ request_ids: z.array(requestId).max(100).optional() }),
  status: z.strictObject({}),
};

export const actionNames = Object.keys(actions);
export const toolInput = z.strictObject({ action: z.enum(actionNames), params: z.record(z.string(), z.unknown()).default({}) });
export const detailedInput = z.discriminatedUnion("action", Object.entries(actions).map(([action, params]) => z.strictObject({ action: z.literal(action), params })));

export function parseRequest(input) {
  const envelope = toolInput.parse(input);
  return { action: envelope.action, params: actions[envelope.action].parse(envelope.params) };
}

export const projectSchema = z.strictObject({
  schema_version: z.literal(1), id,
  ...projectFields,
  created_at: z.iso.datetime(), updated_at: z.iso.datetime(),
});
export const actorSchema = z.strictObject({ device_id: id, device_label: shortText, session_id: z.string().min(1).max(200) });
export const claimSchema = z.strictObject({
  schema_version: z.literal(1), id, project_id: id, actor: actorSchema, task: shortText, branch, scopes,
  state: z.enum(["active", "done", "released"]), created_at: z.iso.datetime(), updated_at: z.iso.datetime(),
  recovered_by: actorSchema.optional(), recovery_reason: z.string().optional(),
});
