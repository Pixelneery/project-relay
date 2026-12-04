import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { git } from "../src/git.js";

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL("../bin/relay.js", import.meta.url));

test("fresh CLI devices initialize one hub, share work, and install into isolated configurations", { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "relay cli "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = path.join(root, "hub.git"), gitConfig = path.join(root, "gitconfig");
  await writeFile(gitConfig, "");
  // Restrict Git to file transport so this end-to-end test cannot reach a real hub.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" };
  const hub = "https://github.com/example-owner/relay-hub.git";
  await git(["config", "--file", gitConfig, `url.${pathToFileURL(remote).href}.insteadOf`, hub], { env });
  await git(["init", "--bare", remote], { env });
  const desktop = { home: path.join(root, "desktop state"), session: "desktop-task" };
  const laptop = { home: path.join(root, "laptop state"), session: "laptop-task" };
  const cli = async (device, args) => {
    const result = await exec(process.execPath, [cliPath, "--home", device.home, "--session", device.session, ...args], { cwd: root, env, timeout: 20000 });
    return JSON.parse(result.stdout);
  };
  const input = async (name, params) => {
    const file = path.join(root, `${name}.json`);
    await writeFile(file, JSON.stringify(params));
    return file;
  };

  const first = await cli(desktop, ["setup", "--hub", hub, "--device", "Desktop", "--initialize-hub"]);
  assert.equal(first.ok, true);
  assert.equal(first.initialized, true);
  const second = await cli(laptop, ["setup", "--hub", hub, "--device", "Laptop"]);
  assert.equal(second.ok, true);
  assert.notEqual(first.device_id, second.device_id);
  assert.equal(second.hub_url, first.hub_url);

  const projectFile = await input("project", { name: "CLI Example", repositories: [{ url: "https://github.com/example-owner/example-app" }] });
  const added = await cli(desktop, ["call", "projects.add", "--file", projectFile]);
  assert.equal(added.status, "published");
  assert.match(added.data.request_id, /^[a-f0-9-]{36}$/);
  const project = added.data.project;
  assert.equal((await cli(laptop, ["projects"])).data.items[0].id, project.id);

  const claimFile = await input("claim", { project_id: project.id, task: "Settings", branch: "settings", scopes: [{ repo_id: project.repositories[0].id, path: "src/settings", kind: "directory" }] });
  const claimed = await cli(desktop, ["call", "work.claim", "--file", claimFile]);
  assert.equal(claimed.status, "published");
  await assert.rejects(() => cli(laptop, ["call", "work.claim", "--file", claimFile]), (error) => JSON.parse(error.stdout).error.code === "CLAIM_CONFLICT");

  const body = "Settings work is ready for review. Application code has not been published.";
  const handoffFile = await input("handoff", { project_id: project.id, title: "Continue on the laptop", body_markdown: body, claim_ids: [claimed.data.claim.id] });
  const handoff = await cli(desktop, ["call", "work.handoff", "--file", handoffFile]);
  assert.equal(handoff.status, "published");
  const opened = await cli(laptop, ["open", "CLI Example"]);
  assert.deepEqual(opened.data.current_work, []);
  assert.equal(opened.data.latest_handoff.id, handoff.data.message_id);
  const readFileInput = await input("read", { project_id: project.id, message_ids: [handoff.data.message_id] });
  assert.equal((await cli(laptop, ["call", "messages.read", "--file", readFileInput])).data.messages[0].body_markdown.trimEnd(), body);

  for (const mode of ["plugin", "mcp"]) {
    const directory = path.join(root, `${mode} config`);
    const result = await cli(desktop, ["install", "--mode", mode, "--config-dir", directory]);
    assert.equal(result.mode, mode);
    const config = JSON.parse(await readFile(result.config_file, "utf8"));
    if (mode === "plugin") assert.equal(config.plugins.length, 1);
    else assert.deepEqual(config.mcp.servers.relay.command, [process.execPath, cliPath, "mcp"]);
    assert.equal(await readFile(path.join(result.skill_directory, ".relay-installed"), "utf8"), "pixelneery/project-relay\n");
  }
  assert.equal((await cli(laptop, ["status"])).data.projects, 1);
});
