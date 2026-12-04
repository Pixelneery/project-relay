import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { uuid, writeAtomic, readJson, repositoryUrl } from "./util.js";
import { RelayError } from "./errors.js";

const configSchema = z.strictObject({
  schema_version: z.literal(1), device_id: z.string().regex(/^[\w-]{1,100}$/), device_label: z.string().trim().min(1).max(100),
  hub_url: z.string().min(1).max(1000), hub_branch: z.string().default("relay-data"),
  local_paths: z.record(z.string(), z.string()).default({}),
});

export function relayHome() {
  if (process.env.PROJECT_RELAY_HOME) return path.resolve(process.env.PROJECT_RELAY_HOME);
  return process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "project-relay") : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "project-relay");
}

export async function loadConfig(home = relayHome()) {
  const file = path.join(home, "config.json");
  const config = await readJson(file, null);
  if (!config) throw new RelayError("NOT_CONFIGURED", "Run relay setup --hub https://github.com/YOUR-ACCOUNT/relay-hub.git --device <device-label> first. Use your own private hub repository.");
  try { return { ...configSchema.parse(config), home }; }
  catch { throw new RelayError("INVALID_CONFIG", `Invalid local Relay configuration at ${file}.`); }
}

export async function saveConfig({ home = relayHome(), hub_url, hub_branch = "relay-data", device_label }) {
  const previous = await readJson(path.join(home, "config.json"), null);
  const clean = repositoryUrl(hub_url).url + ".git";
  const config = configSchema.parse({
    schema_version: 1, device_id: previous?.device_id || `device_${uuid()}`,
    device_label: device_label || previous?.device_label || os.hostname(),
    hub_url: clean, hub_branch,
    local_paths: previous?.local_paths || {},
  });
  await writeAtomic(path.join(home, "config.json"), config);
  return { ...config, home };
}
