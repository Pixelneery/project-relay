import { spawn } from "node:child_process";
import { RelayError } from "./errors.js";

export class GitError extends RelayError {
  constructor(args, code, stderr) {
    const safe = stderr.replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/g, "https://[redacted]@").slice(0, 3000);
    super("GIT_ERROR", safe.trim() || `Git exited with code ${code}.`, { exit_code: code });
    this.gitArgs = args;
    this.exitCode = code;
    this.stderr = safe;
  }
}

export function git(args, { cwd, input, env, signal, timeout = 25000, maxBytes = 32 * 1024 * 1024, binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["--no-pager", "-c", "credential.interactive=never", ...args], {
      cwd, windowsHide: true, signal, timeout,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", GIT_NO_REPLACE_OBJECTS: "1", LC_ALL: "C", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = [], errors = [];
    let bytes = 0, overflow = false;
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) { overflow = true; child.kill(); } else output.push(chunk);
    });
    child.stderr.on("data", (chunk) => { if (errors.reduce((sum, value) => sum + value.length, 0) < 10000) errors.push(chunk); });
    child.once("error", reject);
    child.once("close", (code, killedBy) => {
      if (overflow) return reject(new RelayError("HUB_TOO_LARGE", "Git output exceeded the configured snapshot limit."));
      if (signal?.aborted) return reject(signal.reason || new DOMException("Aborted", "AbortError"));
      if (killedBy || code !== 0) return reject(new GitError(args, code, Buffer.concat(errors).toString("utf8") || `Git was interrupted (${killedBy}).`));
      const data = Buffer.concat(output);
      resolve(binary ? data : data.toString("utf8"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export async function repositoryAt(directory, signal) {
  try { return (await git(["config", "--get", "remote.origin.url"], { cwd: directory, signal })).trim(); }
  catch (error) { if (signal?.aborted) throw error; return undefined; }
}
