import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cp, mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { parse, modify, applyEdits } from "jsonc-parser";
import { requireThat } from "./errors.js";
import { now, writeAtomic } from "./util.js";

export const packageRoot = fileURLToPath(new URL("../", import.meta.url));

export async function installOpenCode({ configDirectory = path.join(os.homedir(), ".config", "opencode"), mode = "plugin" } = {}) {
  await mkdir(configDirectory, { recursive: true });
  let configFile = path.join(configDirectory, "opencode.jsonc"), source;
  try { source = await readFile(configFile, "utf8"); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    configFile = path.join(configDirectory, "opencode.json");
    try { source = await readFile(configFile, "utf8"); }
    catch (missing) { if (missing.code !== "ENOENT") throw missing; source = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'; }
  }
  const errors = [];
  const config = parse(source, errors, { allowTrailingComma: true });
  requireThat(!errors.length && config && typeof config === "object" && !Array.isArray(config), "INVALID_CONFIG", "OpenCode configuration could not be parsed; no changes were made.");
  let target, value;
  if (mode === "plugin") {
    requireThat(!config.plugins || Array.isArray(config.plugins), "INVALID_CONFIG", "OpenCode plugins must be an array.");
    const portable = packageRoot.replace(/\\/g, "/").replace(/\/$/, "");
    const plugins = config.plugins || [];
    target = ["plugins"];
    value = plugins.some((entry) => entry === portable || entry?.package === portable) ? plugins : [...plugins, portable];
  } else {
    // V2's nested shape is kept separate from pre-existing legacy MCP definitions.
    target = ["mcp", "servers", "relay"];
    value = { type: "local", command: [process.execPath, path.join(packageRoot, "bin", "relay.js"), "mcp"], protocol: "legacy" };
    requireThat(!config.mcp?.servers?.relay || JSON.stringify(config.mcp.servers.relay) === JSON.stringify(value), "EXISTING_INSTALL", "An unrelated MCP server named relay already exists.");
  }
  const skillTarget = path.join(configDirectory, "skills", "project-relay");
  try {
    const existing = await readFile(path.join(skillTarget, "SKILL.md"), "utf8");
    const installed = await readFile(path.join(skillTarget, ".relay-installed"), "utf8").catch(() => "");
    requireThat(["pixelneery/project-relay\n", "pixelneery/relay\n"].includes(installed) || existing === await readFile(path.join(packageRoot, "skills", "project-relay", "SKILL.md"), "utf8"), "EXISTING_SKILL", "An unrelated project-relay skill already exists; preserve it before installing.");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const updated = applyEdits(source, modify(source, target, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }));
  if (updated !== source) {
    try { await copyFile(configFile, configFile + ".relay-backup-" + now().replace(/[:.]/g, "-")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    await writeAtomic(configFile, updated);
  } else {
    try { await readFile(configFile); } catch (error) { if (error.code !== "ENOENT") throw error; await writeAtomic(configFile, updated); }
  }
  await mkdir(skillTarget, { recursive: true });
  await cp(path.join(packageRoot, "skills", "project-relay"), skillTarget, { recursive: true });
  await writeFile(path.join(skillTarget, ".relay-installed"), "pixelneery/project-relay\n");
  return { mode, config_file: configFile, skill_directory: skillTarget, package: packageRoot, note: "OpenCode V2 reloads configuration automatically. Use /reload if the integration is not yet listed." };
}
