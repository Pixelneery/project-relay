import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rename, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { git, GitError } from "../src/git.js";
import { HubStore } from "../src/store.js";
import { Relay } from "../src/relay.js";
import { uuid } from "../src/util.js";
import { installOpenCode } from "../src/install.js";
import { parse } from "jsonc-parser";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "project-relay-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = path.join(root, "hub.git");
  await git(["init", "--bare", remote]);
  const config = (device) => ({ home: path.join(root, device), hub_url: remote, hub_branch: "relay-data", device_id: `device_${device}`, device_label: device });
  const a = new Relay(config("a")), b = new Relay(config("b"));
  await a.store.initialize();
  return { root, remote, a, b, config };
}

const call = (relay, action, params = {}, sessionId = "session-1") => relay.execute({ action, params }, { sessionId });
const write = (relay, action, params = {}, sessionId) => call(relay, action, { request_id: uuid(), ...params }, sessionId);

async function add(relay, name = "Example", repo = "https://github.com/example-owner/example-app", other = {}) {
  const result = await write(relay, "projects.add", { name, repositories: [{ url: repo }], ...other });
  assert.equal(result.status, "published", JSON.stringify(result));
  return result.data.project;
}

function barrier() {
  let entered = 0, release;
  const ready = new Promise((resolve) => { release = resolve; });
  return async ({ attempt }) => { if (attempt) return; if (++entered === 2) release(); await ready; };
}

test("two devices share active projects, canonical URLs, statuses, and stable IDs", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a, "My App", "git@github.com:Example-Owner/Example-App.git");
  const listed = await call(b, "projects.list");
  assert.equal(listed.data.items[0].id, project.id);
  assert.equal(listed.data.items[0].repositories[0].url, "https://github.com/Example-Owner/Example-App");
  const opened = await call(b, "project.open", { repository_url: "https://github.com/example-owner/example-app.git" });
  assert.equal(opened.data.project.id, project.id);
  const paused = await write(b, "projects.update", { project_id: project.id, expected_revision: opened.data.project.revision, patch: { status: "paused" } });
  assert.equal(paused.status, "published");
  assert.equal((await call(a, "projects.list")).data.items.length, 0);
  assert.equal((await call(a, "projects.list", { status: ["paused"] })).data.items[0].id, project.id);
  const board = await git([`--git-dir=${a.store.cache}`, "show", `${paused.freshness.hub_commit}:PROJECTS.md`]);
  assert.match(board, /No active projects yet/);
});

test("simultaneous messages survive rejected pushes and duplicate IDs replay once", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const gate = barrier(); a.store.hooks.beforePush = gate; b.store.hooks.beforePush = gate;
  const first = { request_id: uuid(), project_id: project.id, kind: "update", title: "Device A", body_markdown: "Interface ready." };
  const second = { request_id: uuid(), project_id: project.id, kind: "question", title: "Device B", body_markdown: "Which response shape?" };
  const results = await Promise.all([call(a, "messages.send", first), call(b, "messages.send", second)]);
  for (const result of results) assert.equal(result.status, "published", JSON.stringify(result));
  a.store.hooks.beforePush = undefined; b.store.hooks.beforePush = undefined;
  assert.equal((await call(a, "messages.list", { project_id: project.id })).data.items.length, 2);
  const duplicate = await call(a, "messages.send", first);
  assert.equal(duplicate.data.replayed, true);
  assert.equal((await call(a, "messages.list", { project_id: project.id })).data.items.length, 2);
  const reuse = await call(a, "messages.send", { ...first, body_markdown: "Different payload." });
  assert.equal(reuse.error.code, "REQUEST_ID_REUSE");
});

test("a lost push response reconciles by request ID without duplicate publication", async (t) => {
  const { a } = await fixture(t);
  const project = await add(a);
  const original = a.store.run.bind(a.store);
  let interrupted = false;
  a.store.run = async (args, options) => {
    const result = await original(args, options);
    if (args[0] === "push" && !interrupted) { interrupted = true; throw new GitError(args, 128, "Simulated response loss after the remote accepted the push."); }
    return result;
  };
  const params = { request_id: uuid(), project_id: project.id, kind: "update", title: "One message", body_markdown: "The response may be lost." };
  const result = await call(a, "messages.send", params);
  assert.equal(result.status, "published", JSON.stringify(result));
  assert.equal(result.data.replayed, true);
  assert.equal((await call(a, "messages.list", { project_id: project.id })).data.items.length, 1);
  assert.equal((await a.store.pending()).length, 0);
});

test("pagination stays on its original snapshot while new projects arrive", async (t) => {
  const { a, b } = await fixture(t);
  await add(a, "Alpha", "https://github.com/example-owner/alpha");
  await add(a, "Bravo", "https://github.com/example-owner/bravo");
  const first = await call(b, "projects.list", { limit: 1 });
  await add(a, "Aardvark", "https://github.com/example-owner/aardvark");
  const second = await call(b, "projects.list", { limit: 1, cursor: first.data.next_cursor });
  assert.equal(first.data.items[0].name, "Alpha");
  assert.equal(second.data.items[0].name, "Bravo");
  assert.equal(first.data.snapshot, second.data.snapshot);
  assert.equal((await call(b, "projects.list", { limit: 2, cursor: first.data.next_cursor })).error.code, "INVALID_CURSOR");
});

test("simultaneous overlapping claims have exactly one confirmed winner", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const gate = barrier(); a.store.hooks.beforePush = gate; b.store.hooks.beforePush = gate;
  const params = { project_id: project.id, task: "Settings", branch: "feature/settings", scopes: [{ repo_id: project.repositories[0].id, path: "src/ui", kind: "directory" }] };
  const results = await Promise.all([write(a, "work.claim", params), write(b, "work.claim", params)]);
  assert.equal(results.filter((result) => result.status === "published").length, 1, JSON.stringify(results));
  assert.equal(results.filter((result) => result.error?.code === "CLAIM_CONFLICT").length, 1, JSON.stringify(results));
});

test("claims overlap across projects sharing one repository, but disjoint paths work", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const other = await add(b, "Other", "https://github.com/example-owner/example-app", { allow_shared_repositories: true });
  const repo_id = project.repositories[0].id;
  assert.equal(other.repositories[0].id, repo_id);
  assert.equal((await write(a, "work.claim", { project_id: project.id, task: "UI", branch: "ui", scopes: [{ repo_id, path: "src/UI", kind: "directory" }] })).status, "published");
  const blocked = await write(b, "work.claim", { project_id: other.id, task: "UI", branch: "ui-other", scopes: [{ repo_id, path: "src/ui/settings.js", kind: "file" }] });
  assert.equal(blocked.error.code, "CLAIM_CONFLICT");
  assert.equal((await write(b, "work.claim", { project_id: other.id, task: "API", branch: "api", scopes: [{ repo_id, path: "src/api", kind: "directory" }] })).status, "published");
});

test("concurrent registry changes reject stale revisions without losing data", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const gate = barrier(); a.store.hooks.beforePush = gate; b.store.hooks.beforePush = gate;
  const params = { project_id: project.id, expected_revision: project.revision };
  const results = await Promise.all([
    write(a, "projects.update", { ...params, patch: { next_action: "Review UI" } }),
    write(b, "projects.update", { ...params, patch: { next_action: "Review API" } }),
  ]);
  assert.equal(results.filter((result) => result.status === "published").length, 1);
  assert.equal(results.filter((result) => result.error?.code === "STALE_PROJECT").length, 1, JSON.stringify(results));
});

test("new sessions see acknowledged unresolved questions and latest handoff", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const question = await write(a, "messages.send", { project_id: project.id, kind: "question", title: "API", body_markdown: "What response shape?" });
  const handoff = await write(a, "work.handoff", { project_id: project.id, title: "Review ready", body_markdown: "Read the API question before integration." });
  await write(b, "messages.ack", { project_id: project.id, message_ids: [question.data.message_id, handoff.data.message_id] });
  const briefing = await call(b, "project.open", { project_id: project.id }, "new-session");
  assert.equal(briefing.data.unresolved[0].id, question.data.message_id);
  assert.equal(briefing.data.latest_handoff.id, handoff.data.message_id);
  const foreignResolve = await write(b, "messages.send", { project_id: project.id, kind: "reply", title: "Answer", body_markdown: "Use schema A.", reply_to: question.data.message_id, resolves: [question.data.message_id] });
  assert.equal(foreignResolve.error.code, "NOT_THREAD_OWNER");
  assert.equal((await write(a, "messages.send", { project_id: project.id, kind: "reply", title: "Resolved", body_markdown: "Schema A confirmed.", reply_to: question.data.message_id, resolves: [question.data.message_id] })).status, "published");
  assert.equal((await call(b, "project.open", { project_id: project.id })).data.unresolved.length, 0);
});

test("offline notes queue, cached reads label age, and claims never succeed offline", async (t) => {
  const { a, remote } = await fixture(t);
  const project = await add(a);
  await rename(remote, remote + ".offline");
  const cached = await call(a, "projects.list");
  assert.equal(cached.status, "cached");
  assert.equal(cached.freshness.source, "cache");
  const note = await write(a, "messages.send", { project_id: project.id, kind: "update", title: "Offline note", body_markdown: "Awaiting connection." });
  assert.equal(note.status, "queued");
  const claim = await write(a, "work.claim", { project_id: project.id, task: "Offline", branch: "offline", scopes: [{ repo_id: project.repositories[0].id, path: ".", kind: "directory" }] });
  assert.notEqual(claim.status, "published");
  await rename(remote + ".offline", remote);
  const sync = await call(a, "sync");
  assert.equal(sync.ok, true, JSON.stringify(sync));
  assert.equal(sync.data.pending.length, 0);
  assert.equal((await call(a, "messages.list", { project_id: project.id })).data.items.length, 1);
});

test("offline claim-releasing handoff remains a draft until explicitly retried", async (t) => {
  const { a, b, remote } = await fixture(t);
  const project = await add(a);
  const claim = await write(a, "work.claim", { project_id: project.id, task: "UI", branch: "ui", scopes: [{ repo_id: project.repositories[0].id, path: "src/ui", kind: "directory" }] });
  await rename(remote, remote + ".offline");
  const handoff = await write(a, "work.handoff", { project_id: project.id, title: "Paused", body_markdown: "Continue review.", claim_ids: [claim.data.claim.id] });
  assert.equal(handoff.data.mode, "draft");
  await rename(remote + ".offline", remote);
  await call(a, "sync");
  assert.equal((await call(b, "project.open", { project_id: project.id })).data.current_work.length, 1);
  assert.equal((await call(a, "sync", { request_ids: [handoff.data.request_id] })).data.pending.length, 0);
  assert.equal((await call(b, "project.open", { project_id: project.id })).data.current_work.length, 0);
});

test("recovery is explicit and stale holders cannot reactivate released work", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const claimed = await write(a, "work.claim", { project_id: project.id, task: "UI", branch: "ui", scopes: [{ repo_id: project.repositories[0].id, path: "src/ui", kind: "directory" }] });
  const claim = claimed.data.claim;
  const recovery = await write(b, "work.recover", { project_id: project.id, claims: [{ claim_id: claim.id, expected_revision: claim.revision }], reason: "The user requested recovery after the old session ended." });
  assert.equal(recovery.status, "published");
  const stale = await write(a, "work.claim", { project_id: project.id, claim_id: claim.id, expected_revision: claim.revision, task: "UI", branch: "ui", scopes: claim.scopes });
  assert.equal(stale.error.code, "STALE_CLAIM");
});

test("handoff atomically releases claims and does not fabricate code availability", async (t) => {
  const { a, b } = await fixture(t);
  const project = await add(a);
  const claimed = await write(a, "work.claim", { project_id: project.id, task: "UI", branch: "ui", scopes: [{ repo_id: project.repositories[0].id, path: "src/ui", kind: "directory" }] });
  const handoff = await write(a, "work.handoff", { project_id: project.id, title: "Review", body_markdown: "Local changes are not published.", claim_ids: [claimed.data.claim.id], code_refs: [{ repo_id: project.repositories[0].id, branch: "ui" }] });
  assert.equal(handoff.status, "published");
  assert.equal(handoff.data.code_refs[0].availability, "unverified");
  const briefing = await call(b, "project.open", { project_id: project.id });
  assert.equal(briefing.data.current_work.length, 0);
  assert.equal(briefing.data.latest_handoff.id, handoff.data.message_id);
  const full = await call(b, "messages.read", { project_id: project.id, message_ids: [handoff.data.message_id] });
  assert.match(full.data.messages[0].body_markdown, /not published/);
});

test("relay never changes the application's dirty worktree, index, or branch", async (t) => {
  const { a, root } = await fixture(t);
  const project = await add(a);
  const application = path.join(root, "application");
  await mkdir(application);
  await git(["init", application]);
  await git(["remote", "add", "origin", "https://github.com/example-owner/example-app.git"], { cwd: application });
  await writeFile(path.join(application, "staged.txt"), "staged\n");
  await git(["add", "staged.txt"], { cwd: application });
  await writeFile(path.join(application, "untracked.txt"), "local-only\n");
  const before = await git(["status", "--porcelain=v1", "--branch"], { cwd: application });
  const result = await a.execute({ action: "project.open", params: {} }, { directory: application, sessionId: "session-1" });
  assert.equal(result.data.project.id, project.id);
  await write(a, "messages.send", { project_id: project.id, kind: "update", title: "No side effects", body_markdown: "App untouched." });
  assert.equal(await git(["status", "--porcelain=v1", "--branch"], { cwd: application }), before);
});

test("OpenCode installation preserves config and comments and can be repeated", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "relay-install-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "opencode.jsonc");
  await writeFile(file, '{\n  // keep this comment\n  "model": "existing/model",\n  "mcp": { "existing": { "url": "https://example.invalid/mcp" } }\n}\n');
  await installOpenCode({ configDirectory: root });
  await installOpenCode({ configDirectory: root });
  const text = await readFile(file, "utf8"), config = parse(text);
  assert.match(text, /keep this comment/);
  assert.equal(config.model, "existing/model");
  assert.equal(config.mcp.existing.url, "https://example.invalid/mcp");
  assert.equal(config.plugins.length, 1);
  assert.match(await readFile(path.join(root, "skills", "project-relay", "SKILL.md"), "utf8"), /projects.list/);
  assert.ok((await readdir(root)).some((name) => name.includes("relay-backup")));
});
