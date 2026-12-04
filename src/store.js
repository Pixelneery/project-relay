import path from "node:path";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import lockfile from "proper-lockfile";
import { git, GitError } from "./git.js";
import { RelayError, requireThat } from "./errors.js";
import { digest, uuid, json, now, readJson, writeAtomic, blobId } from "./util.js";
import { snapshot, projectBoard } from "./records.js";

const supportedPath = /^(relay-schema\.json|projects\/[\w-]+\/(project\.json|messages\/[\w-]+\.md|claims\/[\w-]+\.json)|receipts\/[\w-]+\/[\w-]+\.json)$/;

export class HubStore {
  constructor({ home, hub_url, hub_branch = "relay-data", hooks = {}, timeout = 25000 }) {
    this.home = home;
    this.remote = hub_url;
    this.branch = hub_branch;
    requireThat(typeof hub_branch === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(hub_branch) && !hub_branch.includes("..") && !hub_branch.includes("//") && !hub_branch.endsWith("/") && !hub_branch.endsWith(".") && !hub_branch.split("/").some((part) => part.endsWith(".lock") || part.startsWith(".")), "INVALID_BRANCH", "Invalid hub branch name.");
    this.key = digest(`${hub_url}\0${hub_branch}`).slice(0, 24);
    this.cache = path.join(home, "cache", this.key + ".git");
    this.observation = path.join(home, "cache", this.key + ".json");
    this.outbox = path.join(home, "outbox", this.key);
    this.hooks = hooks;
    this.timeout = timeout;
  }

  run(args, options = {}) {
    return git([`--git-dir=${this.cache}`, ...args], { timeout: this.timeout, ...options });
  }

  async locked(action) {
    await mkdir(path.dirname(this.cache), { recursive: true });
    const unlock = await lockfile.lock(this.cache, {
      realpath: false, lockfilePath: this.cache + ".lock", stale: 120000, update: 10000,
      retries: { retries: 30, minTimeout: 50, maxTimeout: 500, factor: 1.3 },
    });
    try {
      try { await readFile(path.join(this.cache, "HEAD")); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        await git(["init", "--bare", "--object-format=sha1", this.cache]);
        await this.run(["remote", "add", "origin", this.remote]);
      }
      // Compare the stored URL; remote get-url applies the user's transport rewrites.
      const origin = (await this.run(["config", "--get", "remote.origin.url"])).trim();
      requireThat(origin === this.remote, "INVALID_CACHE", "The hub cache belongs to a different remote.");
      return await action();
    } finally { await unlock(); }
  }

  async fetch(signal) {
    try {
      await this.run(["fetch", "--no-tags", "origin", `refs/heads/${this.branch}`], { signal });
      return (await this.run(["rev-parse", "FETCH_HEAD"], { signal })).trim();
    } catch (error) {
      if (error instanceof GitError && /couldn't find remote ref/i.test(error.stderr)) {
        throw new RelayError("HUB_BRANCH_MISSING", `The hub branch ${this.branch} does not exist. Initialize it explicitly during setup.`);
      }
      throw error;
    }
  }

  async load(commit, signal) {
    const tree = await this.run(["ls-tree", "-r", "-z", "--full-tree", commit], { signal });
    const entries = tree.split("\0").filter(Boolean).map((line) => {
      const tab = line.indexOf("\t");
      const [mode, type, oid] = line.slice(0, tab).split(" ");
      return { mode, type, oid, file: line.slice(tab + 1) };
    }).filter((entry) => supportedPath.test(entry.file));
    requireThat(entries.length <= 10000 && entries.every((entry) => entry.type === "blob" && entry.mode === "100644"), "INVALID_HUB", "Hub data must contain ordinary files and fit within 10,000 records.");
    const data = entries.length ? await this.run(["cat-file", "--batch"], { signal, binary: true, input: entries.map((entry) => entry.oid).join("\n") + "\n" }) : Buffer.alloc(0);
    const files = new Map();
    let offset = 0;
    for (const entry of entries) {
      const end = data.indexOf(10, offset);
      requireThat(end !== -1, "INVALID_CACHE", "Incomplete Git object response.");
      const [oid, type, sizeText] = data.subarray(offset, end).toString("utf8").split(" ");
      const size = Number(sizeText);
      requireThat(type === "blob" && oid === entry.oid && Number.isSafeInteger(size) && size >= 0 && size <= 1024 * 1024 && end + size + 2 <= data.length, "INVALID_HUB", "Invalid or oversized shared record.");
      const text = data.subarray(end + 1, end + 1 + size).toString("utf8");
      files.set(entry.file, { oid, text, order: 0 });
      offset = end + size + 2;
    }
    // Commit ancestry is the publication order; device clocks are descriptive only.
    const history = await this.run(["log", "--reverse", "--format=", "--name-only", commit, "--", "projects"], { signal });
    let order = 0;
    for (const file of history.split("\n")) {
      if (/\/messages\/[\w-]+\.md$/.test(file) && files.has(file)) files.get(file).order = ++order;
    }
    return snapshot(files, commit);
  }

  async remember(state) {
    const observed_at = now();
    await this.run(["update-ref", "refs/relay/snapshot", state.commit]);
    await writeAtomic(this.observation, { commit: state.commit, observed_at });
    return { source: "remote", hub_commit: state.commit, observed_at };
  }

  async read({ signal, allowCached = true, commit } = {}) {
    return this.locked(async () => {
      try {
        const current = await this.fetch(signal);
        const head = await this.load(current, signal);
        const freshness = await this.remember(head);
        if (commit && commit !== current) {
          await this.assertAncestor(commit, current, signal);
          return { state: await this.load(commit, signal), freshness: { ...freshness, hub_commit: commit, latest_hub_commit: current } };
        }
        return { state: head, freshness };
      } catch (error) {
        if (signal?.aborted || !(error instanceof GitError) || !allowCached) throw error;
        const saved = await readJson(this.observation, null);
        if (!saved) throw error;
        return {
          state: await this.load(commit || saved.commit, signal),
          freshness: { source: "cache", hub_commit: commit || saved.commit, observed_at: saved.observed_at, network_error: error.message },
        };
      }
    });
  }

  async assertAncestor(ancestor, current, signal) {
    try { await this.run(["merge-base", "--is-ancestor", ancestor, current], { signal }); }
    catch (error) {
      if (signal?.aborted) throw error;
      throw new RelayError("HISTORY_CHANGED", "The earlier cursor is not in this hub's current history. Open a fresh project briefing.");
    }
  }

  async since(ancestor, current, signal) {
    await this.assertAncestor(ancestor, current, signal);
    const changed = await this.run(["diff", "--name-only", ancestor, current, "--", "projects"], { signal });
    return new Set(changed.split("\n").filter((file) => /\/messages\/[\w-]+\.md$/.test(file)));
  }

  async commit(parent, changes, message, signal) {
    const index = path.join(this.cache, "relay-index-" + uuid());
    const env = {
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: "Project Relay", GIT_AUTHOR_EMAIL: "relay@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Project Relay", GIT_COMMITTER_EMAIL: "relay@users.noreply.github.com",
    };
    try {
      await this.run(parent ? ["read-tree", parent] : ["read-tree", "--empty"], { env, signal });
      const indexEntries = [];
      for (const [file, text] of changes) {
        requireThat(file === "PROJECTS.md" || file === "README.md" || supportedPath.test(file), "INVALID_WRITE", "Refusing to write outside the hub data paths.");
        const oid = (await this.run(["hash-object", "-w", "--stdin"], { input: text, signal })).trim();
        indexEntries.push(`100644 ${oid}\t${file}\0`);
      }
      await this.run(["update-index", "-z", "--index-info"], { input: indexEntries.join(""), env, signal });
      const tree = (await this.run(["write-tree"], { env, signal })).trim();
      return (await this.run(["-c", "commit.gpgsign=false", "commit-tree", tree, ...(parent ? ["-p", parent] : [])], { input: message + "\n", env, signal })).trim();
    } finally { await rm(index, { force: true }); }
  }

  async initialize(signal) {
    return this.locked(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const head = await this.fetch(signal);
          const state = await this.load(head, signal);
          return { state, freshness: await this.remember(state), initialized: false };
        } catch (error) {
          if (error.code !== "HUB_BRANCH_MISSING") throw error;
        }
        const files = new Map([["relay-schema.json", { oid: "", text: json({ schema_version: 1 }), order: 0 }]]);
        const state = snapshot(files, null);
        const changes = new Map([
          ["relay-schema.json", files.get("relay-schema.json").text],
          ["PROJECTS.md", projectBoard(state)],
          ["README.md", "# Relay hub\n\nThis branch stores shared project records and Markdown agent messages.\n\n[Open the active project directory](PROJECTS.md). Use Project Relay to update records so concurrent changes are revalidated. Device configuration and credentials belong on each device.\n"],
        ]);
        const candidate = await this.commit(null, changes, "Initialize Relay hub", signal);
        try {
          await this.run(["push", "--porcelain", "origin", `${candidate}:refs/heads/${this.branch}`], { signal });
          const initialized = await this.load(candidate, signal);
          return { state: initialized, freshness: await this.remember(initialized), initialized: true };
        } catch (error) {
          if (signal?.aborted) throw error;
          try {
            const head = await this.fetch(signal);
            const existing = await this.load(head, signal);
            return { state: existing, freshness: await this.remember(existing), initialized: false };
          } catch (recheck) {
            if (recheck.code !== "HUB_BRANCH_MISSING") throw recheck;
            throw new RelayError("REMOTE_REJECTED", error.message);
          }
        }
      }
      throw new RelayError("CONTENTION", "The hub changed repeatedly during initialization. Retry setup.");
    });
  }

  async mutate(request, hash, reducer, { signal } = {}) {
    return this.locked(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const head = await this.fetch(signal);
        const state = await this.load(head, signal);
        const duplicate = state.events.get(request.params.request_id);
        if (duplicate) {
          requireThat(duplicate.payload_hash === hash, "REQUEST_ID_REUSE", "This request ID already belongs to a different operation or actor.");
          return { data: duplicate.result, replayed: true, freshness: await this.remember(state) };
        }
        const { changes, data } = await reducer(state);
        const combined = new Map(state.files);
        const nextOrder = Math.max(0, ...[...state.events.values()].map((entry) => entry.order || 0)) + 1;
        for (const [file, text] of changes) combined.set(file, { text, oid: blobId(text), order: nextOrder });
        changes.set("PROJECTS.md", projectBoard(snapshot(combined, head)));
        const candidate = await this.commit(head, changes, `Relay: ${request.action} (${request.params.request_id})`, signal);
        await this.hooks.beforePush?.({ attempt, head, candidate, request });
        try {
          await this.run(["push", "--porcelain", "origin", `${candidate}:refs/heads/${this.branch}`], { signal });
          const published = await this.load(candidate, signal);
          return { data, freshness: await this.remember(published), replayed: false };
        } catch (error) {
          // The remote may have accepted the commit even when its response was lost.
          if (signal?.aborted) throw new RelayError("PUBLICATION_UNCERTAIN", "Publication was interrupted. Reconcile this request ID before proceeding.", { request_id: request.params.request_id });
          let remote;
          try { remote = await this.fetch(signal); }
          catch {
            throw new RelayError("PUBLICATION_UNCERTAIN", "The push outcome could not be confirmed. Sync the original request ID before retrying.", { request_id: request.params.request_id });
          }
          const refreshed = await this.load(remote, signal);
          const found = refreshed.events.get(request.params.request_id);
          if (found) {
            requireThat(found.payload_hash === hash, "REQUEST_ID_REUSE", "This request ID already belongs to a different operation.");
            return { data: found.result, replayed: true, freshness: await this.remember(refreshed) };
          }
          if (remote === head) throw new RelayError("REMOTE_REJECTED", error.message);
          await this.assertAncestor(head, remote, signal);
        }
      }
      throw new RelayError("CONTENTION", "Three concurrent hub updates prevented publication. Retry this request ID.");
    });
  }

  async pending() {
    let names;
    try { names = await readdir(this.outbox); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
    const pending = await Promise.all(names.filter((name) => /^[a-f0-9-]+\.json$/i.test(name)).map((name) => readJson(path.join(this.outbox, name))));
    return pending.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async enqueue(entry) {
    await writeAtomic(path.join(this.outbox, entry.request.params.request_id + ".json"), entry);
  }

  async dequeue(requestId) {
    await rm(path.join(this.outbox, requestId + ".json"), { force: true });
  }
}
