import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { z } from "zod";
import { HubStore } from "./store.js";
import { git, GitError, repositoryAt } from "./git.js";
import { RelayError, requireThat, failure } from "./errors.js";
import { parseRequest } from "./schema.js";
import { canonical, digest, uuid, now, json, blobId, repositoryUrl, normalizeScope, overlaps } from "./util.js";
import { encodeMessage, unresolvedMessages } from "./records.js";

const isMutation = (action) => !["projects.list", "project.open", "messages.list", "messages.read", "sync", "status"].includes(action);
const sameActor = (a, b) => a.device_id === b.device_id && a.session_id === b.session_id;
const descending = (a, b) => (b.order || 0) - (a.order || 0) || b.request_id.localeCompare(a.request_id);
const record = ({ revision, file, ...value }) => value;
const publicProject = ({ file, ...value }) => value;
const publicClaim = ({ file, ...value }) => value;
const messageSummary = (message) => ({
  id: message.request_id, project_id: message.project_id, kind: message.kind, title: message.title,
  actor: message.actor, created_at: message.created_at, repo_ids: message.repo_ids || [], paths: message.paths || [],
  ...(message.reply_to ? { reply_to: message.reply_to } : {}),
  excerpt: message.body_markdown.slice(0, 500), truncated: message.body_markdown.length > 500, file: message.file,
});

function cursorFor(state, offset, params) {
  const { cursor, ...filters } = params;
  return Buffer.from(JSON.stringify({ commit: state.commit, offset, filter: digest(canonical(filters)) })).toString("base64url");
}

function readCursor(params) {
  if (!params.cursor) return undefined;
  try {
    const cursor = JSON.parse(Buffer.from(params.cursor, "base64url").toString("utf8"));
    const { cursor: _, ...filters } = params;
    requireThat(/^[a-f0-9]{40}$/.test(cursor.commit) && Number.isSafeInteger(cursor.offset) && cursor.offset >= 0 && cursor.filter === digest(canonical(filters)), "INVALID_CURSOR", "The cursor does not match this query.");
    return cursor;
  } catch (error) {
    if (error instanceof RelayError) throw error;
    throw new RelayError("INVALID_CURSOR", "Invalid pagination cursor.");
  }
}

function page(items, state, params, cursor) {
  const offset = cursor?.offset || 0;
  const selected = items.slice(offset, offset + params.limit);
  const more = offset + params.limit < items.length;
  return { items: selected, has_more: more, next_cursor: more ? cursorFor(state, offset + params.limit, params) : null, snapshot: state.commit };
}

function relevant(message, { repo_ids = [], paths = [] } = {}) {
  if (repo_ids.length && message.repo_ids?.length && !message.repo_ids.some((id) => repo_ids.includes(id))) return false;
  return !paths.length || !message.paths?.length || message.paths.some((scope) => paths.some((query) => overlaps(scope, query)));
}

export class Relay {
  constructor(config, { store, codeVerifier } = {}) {
    this.config = config;
    this.store = store || new HubStore(config);
    this.codeVerifier = codeVerifier;
  }

  actor(context = {}) {
    return { device_id: this.config.device_id, device_label: this.config.device_label, session_id: context.sessionId || "cli" };
  }

  async response(data, freshness, status) {
    return { ok: true, status: status || (freshness.source === "cache" ? "cached" : "fresh"), data,
      freshness: { ...freshness, pending_writes: (await this.store.pending()).length } };
  }

  async execute(input, context = {}) {
    try {
      const request = parseRequest(input);
      if (request.action === "sync") return await this.sync(request.params, context);
      if (isMutation(request.action)) return await this.write(request, this.actor(context), context);
      const cursor = request.params.cursor ? readCursor(request.params) : undefined;
      const { state, freshness } = await this.store.read({ signal: context.signal, commit: cursor?.commit });
      return await this.response(await this.read(request, state, context, cursor), freshness);
    } catch (error) {
      if (error instanceof z.ZodError) return failure(new RelayError("INVALID_INPUT", "Invalid Relay input.", { issues: error.issues.map(({ path, message }) => ({ path: path.join("."), message })) }));
      return failure(error);
    }
  }

  project(state, id) {
    const project = state.projects.find((value) => value.id === id);
    requireThat(project, "PROJECT_NOT_FOUND", "The requested project is not registered.", { project_id: id });
    return project;
  }

  validateScopes(project, scopes = []) {
    return scopes.map((scope) => {
      requireThat(project.repositories.some((repo) => repo.id === scope.repo_id), "REPOSITORY_NOT_IN_PROJECT", "A scope refers to a repository outside this project.");
      return normalizeScope(scope);
    });
  }

  async selectProject(state, params, context) {
    if (params.project_id) return this.project(state, params.project_id);
    const remote = params.repository_url || (!params.query && context.directory ? await repositoryAt(context.directory, context.signal) : undefined);
    let candidates;
    if (remote) {
      const identity = repositoryUrl(remote).identity;
      candidates = state.projects.filter((project) => project.repositories.some((repo) => repositoryUrl(repo.url).identity === identity));
    } else if (params.query) {
      const query = params.query.toLowerCase();
      const exact = state.projects.filter((project) => [project.name, ...project.aliases].some((name) => name.toLowerCase() === query));
      candidates = exact.length ? exact : state.projects.filter((project) => [project.name, ...project.aliases, ...project.repositories.map((repo) => repo.url)].some((value) => value.toLowerCase().includes(query)));
    } else throw new RelayError("PROJECT_SELECTOR_REQUIRED", "Supply a project ID, name, or repository URL, or run inside its Git checkout.");
    requireThat(candidates.length, "PROJECT_NOT_FOUND", "No registered project matches this repository or name.");
    requireThat(candidates.length === 1, "AMBIGUOUS_PROJECT", "More than one project matches; choose a project ID.", { candidates: candidates.map(publicProject) });
    return candidates[0];
  }

  async read({ action, params }, state, context, cursor) {
    if (action === "status") {
      const pending = await this.store.pending();
      return {
        device_id: this.config.device_id, device_label: this.config.device_label,
        hub_url: this.config.hub_url, hub_branch: this.config.hub_branch,
        pending: pending.map((entry) => ({ request_id: entry.request.params.request_id, action: entry.request.action, mode: entry.mode, created_at: entry.created_at })),
        projects: state.projects.length,
      };
    }
    if (action === "projects.list") {
      const query = params.query?.toLowerCase();
      const projects = state.projects.filter((project) => params.status.includes(project.status) &&
        (!query || [project.name, ...project.aliases, ...project.repositories.map((repo) => repo.url)].some((value) => value.toLowerCase().includes(query))) &&
        (!params.tags?.length || params.tags.every((tag) => project.tags.includes(tag))))
        .sort((a, b) => a.name.localeCompare(b.name)).map((project) => {
          const latest = state.messages.filter((message) => message.project_id === project.id).sort(descending);
          return { ...publicProject(project), current_work: state.claims.filter((claim) => claim.project_id === project.id && claim.state === "active").map(publicClaim), latest_activity: latest[0] ? messageSummary(latest[0]) : null, latest_handoff: latest.find((message) => message.kind === "handoff") ? messageSummary(latest.find((message) => message.kind === "handoff")) : null };
        });
      return page(projects, state, params, cursor);
    }
    if (action === "project.open") {
      const project = await this.selectProject(state, params, context);
      const repoIds = params.repo_id ? [params.repo_id] : project.repositories.map((repo) => repo.id);
      requireThat(repoIds.every((id) => project.repositories.some((repo) => repo.id === id)), "REPOSITORY_NOT_IN_PROJECT", "The selected repository is outside the project.");
      const scopes = this.validateScopes(project, repoIds.flatMap((repo_id) => (params.paths?.length ? params.paths : ["."]).map((value) => ({ repo_id, path: value.replace(/\/$/, ""), kind: "directory" }))));
      const messages = state.messages.filter((message) => message.project_id === project.id).sort(descending);
      const actor = this.actor(context);
      const unresolved = unresolvedMessages(state, project.id).filter((message) => !message.target_devices?.length || message.target_devices.includes(actor.device_id) || message.actor.device_id === actor.device_id).filter((message) => relevant(message, { repo_ids: repoIds, paths: scopes }));
      return {
        project: publicProject(project),
        current_work: state.claims.filter((claim) => claim.state === "active" && (claim.project_id === project.id || claim.scopes.some((scope) => scopes.some((query) => overlaps(scope, query))))).map((claim) => ({ ...publicClaim(claim), owned_by_this_session: sameActor(claim.actor, actor) })),
        latest_handoff: messages.find((message) => message.kind === "handoff") ? messageSummary(messages.find((message) => message.kind === "handoff")) : null,
        unresolved: unresolved.slice(0, 20).map(messageSummary), unresolved_total: unresolved.length,
        decisions: messages.filter((message) => message.kind === "decision" && relevant(message, { repo_ids: repoIds, paths: scopes })).slice(0, 10).map(messageSummary),
        recent_updates: messages.filter((message) => relevant(message, { repo_ids: repoIds, paths: scopes })).slice(0, 10).map(messageSummary),
        next_action: project.next_action,
      };
    }
    const project = this.project(state, params.project_id);
    if (action === "messages.read") {
      return { messages: params.message_ids.map((id) => {
        const message = state.events.get(id);
        return message?.project_id === project.id ? { ...messageSummary(message), body_markdown: message.body_markdown, markdown: message.markdown, code_refs: message.code_refs || [], truncated: false } : { id, error: "MESSAGE_NOT_FOUND" };
      }) };
    }
    if (action === "messages.list") {
      const scopes = this.validateScopes(project, params.paths);
      const unresolved = new Set(unresolvedMessages(state, project.id).map((message) => message.request_id));
      const changed = params.since_hub_commit ? await this.store.since(params.since_hub_commit, state.commit, context.signal) : null;
      if (params.repo_ids) requireThat(params.repo_ids.every((id) => project.repositories.some((repo) => repo.id === id)), "REPOSITORY_NOT_IN_PROJECT", "Unknown repository filter.");
      const items = state.messages.filter((message) => message.project_id === project.id && (!params.kinds || params.kinds.includes(message.kind)) &&
        (!params.thread_id || message.request_id === params.thread_id || message.reply_to === params.thread_id) &&
        (!params.unresolved_only || unresolved.has(message.request_id)) && (!changed || changed.has(message.file)) && relevant(message, { repo_ids: params.repo_ids, paths: scopes }))
        .sort(descending).map(messageSummary);
      return page(items, state, params, cursor);
    }
    throw new RelayError("INVALID_ACTION", "Unsupported read action.");
  }

  async write(request, actor, context, { queued = false } = {}) {
    const hash = digest(canonical({ request, actor }));
    const existing = (await this.store.pending()).find((entry) => entry.request.params.request_id === request.params.request_id);
    requireThat(!existing || existing.hash === hash, "REQUEST_ID_REUSE", "This request ID belongs to a different pending operation.");
    try {
      const result = await this.store.mutate(request, hash, (state) => this.reduce(request, state, actor, hash, context), { signal: context.signal });
      await this.store.dequeue(request.params.request_id);
      return await this.response({ ...result.data, request_id: request.params.request_id, replayed: result.replayed }, result.freshness, "published");
    } catch (error) {
      const network = error instanceof GitError;
      const uncertain = error.code === "PUBLICATION_UNCERTAIN";
      const canQueue = request.action === "messages.send" || (request.action === "work.handoff" && !request.params.claim_ids.length);
      const draftHandoff = request.action === "work.handoff" && request.params.claim_ids.length > 0;
      if ((network || uncertain || error.code === "CONTENTION") && !context.signal?.aborted && (canQueue || draftHandoff || uncertain)) {
        const mode = uncertain ? "reconcile" : canQueue ? "retry" : "draft";
        if (!queued) await this.store.enqueue({ request, actor, hash, mode, created_at: existing?.created_at || now() });
        return { ok: false, status: uncertain ? "uncertain" : "queued", data: { request_id: request.params.request_id, mode, delivered: false }, error: { code: error.code, message: error.message } };
      }
      if (uncertain && context.signal?.aborted) await this.store.enqueue({ request, actor, hash, mode: "reconcile", created_at: now() });
      throw error;
    }
  }

  normalizeRepositories(values, state) {
    const seen = new Set();
    return values.map((value) => {
      const normalized = repositoryUrl(value.url);
      requireThat(!seen.has(normalized.identity), "DUPLICATE_REPOSITORY", "A project cannot list the same repository twice.");
      seen.add(normalized.identity);
      const known = state.repoByIdentity.get(normalized.identity);
      if (value.id) requireThat((known?.id || normalized.id) === value.id, "REPOSITORY_ID_MISMATCH", "Repository identity does not match its URL. Repository renames need explicit reconciliation.");
      return { id: known?.id || normalized.id, url: known?.url || normalized.url, ...(value.role ? { role: value.role } : {}) };
    });
  }

  uniqueName(project, state) {
    const names = [project.name, ...project.aliases].map((value) => value.toLowerCase());
    requireThat(new Set(names).size === names.length, "DUPLICATE_ALIAS", "A project name and its aliases must be distinct.");
    const match = state.projects.find((other) => other.id !== project.id && [other.name, ...other.aliases].some((value) => names.includes(value.toLowerCase())));
    requireThat(!match, "PROJECT_EXISTS", "A project already uses this name or alias.", { project: match ? publicProject(match) : undefined });
  }

  async reduce({ action, params }, state, actor, hash, context) {
    const changes = new Map();
    const timestamp = now();
    const event = { schema_version: 1, request_id: params.request_id, project_id: params.project_id, operation: action, kind: "event", title: action, actor, created_at: timestamp, payload_hash: hash };
    let data, body = "";
    if (action === "projects.add") {
      const repositories = this.normalizeRepositories(params.repositories, state);
      const shared = state.projects.filter((project) => project.repositories.some((repo) => repositories.some((candidate) => candidate.id === repo.id)));
      requireThat(!shared.length || params.allow_shared_repositories, "PROJECT_EXISTS", "These repositories are already tracked. Use the existing project, or explicitly allow shared repositories.", { candidates: shared.map(publicProject) });
      const project = { schema_version: 1, id: `project_${uuid()}`, name: params.name, aliases: params.aliases, status: params.status, description: params.description, tags: params.tags, repositories, next_action: params.next_action, created_at: timestamp, updated_at: timestamp };
      this.uniqueName(project, state);
      const text = json(project);
      changes.set(`projects/${project.id}/project.json`, text);
      event.project_id = project.id; event.title = `Registered ${project.name}`;
      data = { project: { ...project, revision: blobId(text) } };
    } else {
      const project = this.project(state, params.project_id);
      if (action === "projects.update") {
        requireThat(project.revision === params.expected_revision, "STALE_PROJECT", "The project record changed. Read it again before updating.", { current: publicProject(project) });
        const updated = { ...record(project), ...params.patch, updated_at: timestamp };
        if (params.patch.repositories) {
          updated.repositories = this.normalizeRepositories(params.patch.repositories, state);
          const removed = project.repositories.filter((repo) => !updated.repositories.some((candidate) => candidate.id === repo.id));
          requireThat(!state.claims.some((claim) => claim.state === "active" && claim.project_id === project.id && claim.scopes.some((scope) => removed.some((repo) => repo.id === scope.repo_id))), "OPEN_CLAIM_DEPENDENCY", "Release this project's work claims before removing their repositories.");
        }
        this.uniqueName(updated, state);
        const text = json(updated);
        changes.set(project.file, text);
        event.title = `Updated ${updated.name}`;
        data = { project: { ...updated, revision: blobId(text) }, outstanding_claims: state.claims.filter((claim) => claim.project_id === project.id && claim.state === "active").map(publicClaim) };
      } else if (action === "messages.send" || action === "work.handoff") {
        const scopes = this.validateScopes(project, params.paths);
        const repoIds = params.repo_ids || [...new Set(scopes.map((scope) => scope.repo_id))];
        requireThat(repoIds.every((id) => project.repositories.some((repo) => repo.id === id)), "REPOSITORY_NOT_IN_PROJECT", "A message repository is outside this project.");
        if (params.reply_to) requireThat(state.events.get(params.reply_to)?.project_id === project.id, "MESSAGE_NOT_FOUND", "The reply's parent message is not in this project.");
        for (const id of params.resolves || []) {
          const original = state.events.get(id);
          requireThat(original?.project_id === project.id && ["question", "blocker"].includes(original.kind), "MESSAGE_NOT_FOUND", "Only existing questions or blockers in this project can be resolved.");
          requireThat(original.actor.device_id === actor.device_id, "NOT_THREAD_OWNER", "The originating device must explicitly resolve its question. Reply to the thread with your answer.");
        }
        Object.assign(event, { kind: action === "work.handoff" ? "handoff" : params.kind, title: params.title, repo_ids: repoIds, paths: scopes });
        for (const key of ["task", "branch", "commit", "reply_to", "resolves", "target_devices"]) if (params[key] !== undefined) event[key] = params[key];
        body = params.body_markdown;
        if (action === "work.handoff") {
          const released = this.ownedClaims(state, project, params.claim_ids, actor);
          for (const claim of released) changes.set(claim.file, json({ ...record(claim), state: "released", updated_at: timestamp }));
          event.released_claim_ids = params.claim_ids;
          event.code_refs = [];
          for (const reference of params.code_refs) {
            const repo = project.repositories.find((candidate) => candidate.id === reference.repo_id);
            requireThat(repo, "REPOSITORY_NOT_IN_PROJECT", "A code reference is outside this project.");
            event.code_refs.push(await this.verifyCode(repo, reference, context));
          }
        }
        data = { message_id: params.request_id, ...(action === "work.handoff" ? { released_claim_ids: params.claim_ids, code_refs: event.code_refs } : {}) };
      } else if (action === "messages.ack") {
        for (const id of params.message_ids) requireThat(state.events.get(id)?.project_id === project.id, "MESSAGE_NOT_FOUND", "A requested message is not in this project.");
        const file = `receipts/${actor.device_id}/${project.id}.json`;
        const previous = state.files.has(file) ? JSON.parse(state.files.get(file).text) : { schema_version: 1, device_id: actor.device_id, project_id: project.id, acknowledged: [] };
        previous.acknowledged = [...new Set([...previous.acknowledged, ...params.message_ids])].sort();
        previous.updated_at = timestamp;
        changes.set(file, json(previous));
        event.title = "Acknowledged messages";
        data = { acknowledged: params.message_ids };
      } else if (action === "work.claim") {
        requireThat(project.status === "active", "PROJECT_NOT_ACTIVE", "Activate the project before claiming new work.");
        const scopes = this.validateScopes(project, params.scopes);
        let previous;
        if (params.claim_id) {
          previous = this.ownedClaims(state, project, [params.claim_id], actor)[0];
          requireThat(previous.revision === params.expected_revision && previous.state === "active", "STALE_CLAIM", "This claim changed or was released. Read the project before continuing.", { current: publicClaim(previous) });
        }
        const conflicts = state.claims.filter((claim) => claim.state === "active" && claim.id !== previous?.id && claim.scopes.some((a) => scopes.some((b) => overlaps(a, b))));
        requireThat(!conflicts.length, "CLAIM_CONFLICT", "Another active work claim overlaps these paths.", { claims: conflicts.map(publicClaim) });
        const claim = { schema_version: 1, id: previous?.id || `claim_${uuid()}`, project_id: project.id, actor, task: params.task, branch: params.branch, scopes, state: "active", created_at: previous?.created_at || timestamp, updated_at: timestamp };
        const text = json(claim);
        changes.set(previous?.file || `projects/${project.id}/claims/${claim.id}.json`, text);
        event.title = `Claimed: ${params.task}`;
        data = { claim: { ...claim, revision: blobId(text) } };
      } else if (action === "work.release") {
        const claims = this.ownedClaims(state, project, params.claim_ids, actor);
        requireThat(claims.every((claim) => claim.state === "active" || claim.state === params.outcome), "STALE_CLAIM", "A claim is already in a different terminal state.");
        for (const claim of claims) if (claim.state === "active") changes.set(claim.file, json({ ...record(claim), state: params.outcome, updated_at: timestamp }));
        event.title = `Work ${params.outcome}`; body = params.summary || "";
        data = { claim_ids: params.claim_ids, outcome: params.outcome };
      } else if (action === "work.recover") {
        for (const reference of params.claims) {
          const claim = state.claims.find((value) => value.id === reference.claim_id && value.project_id === project.id);
          requireThat(claim, "CLAIM_NOT_FOUND", "The recovery claim does not exist in this project.");
          requireThat(claim.revision === reference.expected_revision && claim.state === "active", "STALE_CLAIM", "The abandoned claim changed. Read its current state before recovery.", { current: publicClaim(claim) });
          changes.set(claim.file, json({ ...record(claim), state: "released", updated_at: timestamp, recovered_by: actor, recovery_reason: params.reason }));
        }
        event.title = "Recovered abandoned work claims"; body = params.reason;
        event.recovered_claim_ids = params.claims.map((claim) => claim.claim_id);
        data = { released_claim_ids: event.recovered_claim_ids };
      } else throw new RelayError("INVALID_ACTION", "Unsupported write action.");
    }
    event.result = data;
    changes.set(`projects/${event.project_id}/messages/${params.request_id}.md`, encodeMessage(event, body));
    return { changes, data };
  }

  ownedClaims(state, project, ids, actor) {
    requireThat(new Set(ids).size === ids.length, "INVALID_INPUT", "Claim IDs must be unique.");
    return ids.map((id) => {
      const claim = state.claims.find((value) => value.id === id && value.project_id === project.id);
      requireThat(claim, "CLAIM_NOT_FOUND", "The work claim is not in this project.");
      requireThat(sameActor(claim.actor, actor), "NOT_CLAIM_OWNER", "Only the owning device and session may update or release this claim.", { claim: publicClaim(claim) });
      return claim;
    });
  }

  async verifyCode(repo, reference, context) {
    if (this.codeVerifier) return this.codeVerifier(repo, reference, context);
    const result = { ...reference, availability: "unverified", observed_at: now() };
    if (!reference.commit) return { ...result, reason: "No commit was supplied." };
    await mkdir(path.join(this.config.home, "verification"), { recursive: true });
    const temporary = await mkdtemp(path.join(this.config.home, "verification", "proof-"));
    try {
      const ref = reference.branch.startsWith("refs/") ? reference.branch : `refs/heads/${reference.branch}`;
      requireThat(ref.startsWith("refs/heads/") || ref.startsWith("refs/tags/"), "INVALID_BRANCH", "Code references must name a branch or tag.");
      await git(["check-ref-format", ref], { signal: context.signal });
      await git(["init", "--bare", temporary], { signal: context.signal });
      await git([`--git-dir=${temporary}`, "fetch", "--filter=blob:none", "--no-tags", repo.url + ".git", ref], { signal: context.signal });
      const remoteHead = (await git([`--git-dir=${temporary}`, "rev-parse", "FETCH_HEAD"], { signal: context.signal })).trim();
      await git([`--git-dir=${temporary}`, "merge-base", "--is-ancestor", reference.commit, remoteHead], { signal: context.signal });
      return { ...result, availability: "verified_remote", remote_ref: ref, observed_head: remoteHead };
    } catch (error) {
      if (context.signal?.aborted) throw error;
      return { ...result, reason: "The supplied commit could not be verified as reachable from the remote reference." };
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }

  async sync(params, context) {
    const current = await this.store.read({ signal: context.signal, allowCached: false });
    const pending = await this.store.pending();
    const results = [];
    for (const entry of pending) {
      if (params.request_ids && !params.request_ids.includes(entry.request.params.request_id)) continue;
      const event = current.state.events.get(entry.request.params.request_id);
      if (event) {
        requireThat(event.payload_hash === entry.hash, "REQUEST_ID_REUSE", "A queued request ID has a different published payload.");
        await this.store.dequeue(entry.request.params.request_id);
        results.push({ request_id: entry.request.params.request_id, status: "published", data: event.result });
      } else if (entry.mode === "reconcile") {
        await this.store.dequeue(entry.request.params.request_id);
        results.push({ request_id: entry.request.params.request_id, status: "not_published", message: "The uncertain operation was not in the observed hub snapshot. Recheck the project before retrying work." });
      } else if (entry.mode === "draft" && !params.request_ids) {
        results.push({ request_id: entry.request.params.request_id, status: "draft", message: "Explicitly select this request ID to retry a handoff that releases claims." });
      } else {
        try {
          const parsed = parseRequest(entry.request);
          const result = await this.write(parsed, entry.actor, context, { queued: true });
          results.push({ request_id: entry.request.params.request_id, ...result });
        } catch (error) { results.push({ request_id: entry.request.params.request_id, ...failure(error) }); }
      }
    }
    const refreshed = await this.store.read({ signal: context.signal, allowCached: false });
    return this.response({ results, pending: (await this.store.pending()).map((entry) => ({ request_id: entry.request.params.request_id, mode: entry.mode })) }, refreshed.freshness);
  }
}
