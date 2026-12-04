import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), "relay-package-"));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, "Run this check with npm run check:package.");
const npm = (args) => exec(process.execPath, [npmCli, ...args], { cwd: source, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });

try {
  const packed = JSON.parse((await npm(["pack", "--ignore-scripts", "--json", "--pack-destination", temporary])).stdout);
  const artifact = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  const files = new Set(artifact.files.map((file) => file.path));
  const documents = new Set(["package.json", "README.md", "LICENSE", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md"]);
  for (const file of files) assert.ok(documents.has(file) || /^(bin|src|skills|docs)\//.test(file), `Unexpected package file: ${file}`);
  for (const file of ["LICENSE", "README.md", "bin/relay.js", "src/opencode.js", "src/relay.js", "src/mcp.js", "skills/project-relay/SKILL.md"]) {
    assert.ok(files.has(file), `Missing package file: ${file}`);
  }

  const prefix = path.join(temporary, "installed");
  await npm(["install", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund", path.join(temporary, artifact.filename)]);
  const resolve = createRequire(path.join(prefix, "package.json"));
  const plugin = await import(pathToFileURL(resolve.resolve("@pixelneery/project-relay")).href);
  assert.equal(plugin.default.id, "pixelneery.project-relay");
  assert.equal(typeof (await import(pathToFileURL(resolve.resolve("@pixelneery/project-relay/core")).href)).Relay, "function");
  assert.equal(typeof (await import(pathToFileURL(resolve.resolve("@pixelneery/project-relay/mcp")).href)).createServer, "function");

  const installed = path.join(prefix, "node_modules", "@pixelneery", "project-relay");
  const cli = path.join(installed, "bin", "relay.js");
  const help = await exec(process.execPath, [cli, "--help"]);
  assert.match(help.stdout, /YOUR-ACCOUNT\/relay-hub/);
  for (const mode of ["plugin", "mcp"]) {
    const directory = path.join(temporary, `${mode} config`);
    await exec(process.execPath, [cli, "install", "--mode", mode, "--config-dir", directory]);
    const config = JSON.parse(await readFile(path.join(directory, "opencode.json"), "utf8"));
    if (mode === "plugin") assert.deepEqual(config.plugins, [installed.replace(/\\/g, "/")]);
    else assert.deepEqual(config.mcp.servers.relay.command, [process.execPath, cli, "mcp"]);
    assert.equal(await readFile(path.join(directory, "skills", "project-relay", ".relay-installed"), "utf8"), "pixelneery/project-relay\n");
    assert.match(await readFile(path.join(directory, "skills", "project-relay", "SKILL.md"), "utf8"), /work\.handoff/);
  }
  console.log(`Package verified: ${artifact.filename}, exports, CLI, plugin and MCP installation, and copied skill.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
