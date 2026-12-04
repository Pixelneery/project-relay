import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { RelayError, requireThat } from "./errors.js";

export const now = () => new Date().toISOString();
export const uuid = () => randomUUID();
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export const json = (value) => JSON.stringify(value, null, 2) + "\n";
export const blobId = (value) => createHash("sha1").update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest("hex");

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function writeAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${uuid()}.tmp`;
  await writeFile(temporary, typeof value === "string" ? value : json(value), { mode: 0o600, flag: "wx" });
  await rename(temporary, file);
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && arguments.length > 1) return fallback;
    throw error;
  }
}

export function repositoryUrl(value) {
  let normalized = value.trim();
  if (/^git@github\.com:/i.test(normalized)) normalized = normalized.replace(/^git@github\.com:/i, "https://github.com/");
  if (/^ssh:\/\/git@github\.com\//i.test(normalized)) normalized = normalized.replace(/^ssh:\/\/git@github\.com\//i, "https://github.com/");
  let url;
  try { url = new URL(normalized); } catch { throw new RelayError("INVALID_REPOSITORY", "Use a GitHub repository HTTPS or SSH URL."); }
  requireThat(url.protocol === "https:" && url.hostname.toLowerCase() === "github.com" && !url.port && !url.username && !url.password && !url.search && !url.hash,
    "INVALID_REPOSITORY", "Use a github.com repository URL without credentials, query parameters, or a fragment.");
  const segments = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "").split("/").filter(Boolean);
  requireThat(segments.length === 2 && segments.every((part) => /^[a-z\d_.-]+$/i.test(part)) && segments.every((part) => part !== "." && part !== ".."),
    "INVALID_REPOSITORY", "A repository URL must identify exactly one GitHub owner and repository.");
  const identity = segments.join("/").toLowerCase();
  return { url: `https://github.com/${segments.join("/")}`, identity, id: `repo_${digest(identity).slice(0, 24)}` };
}

export function normalizeScope(scope) {
  requireThat(typeof scope.path === "string" && !scope.path.includes("\\") && !/[\0*?\[\]:]/.test(scope.path) && !scope.path.startsWith("/"),
    "INVALID_SCOPE", "Scopes must be literal repository-relative paths using / separators.");
  const segments = scope.path.replace(/\/+$/, "").split("/");
  requireThat(segments.every((part) => part !== ".." && part !== "") && (scope.path === "." || segments.every((part) => part !== ".")),
    "INVALID_SCOPE", "Scopes cannot contain empty, . or .. path segments (except . for the whole repository).");
  const normalized = segments.join("/").normalize("NFC");
  requireThat(normalized !== "." || scope.kind === "directory", "INVALID_SCOPE", "The repository root is a directory scope.");
  return { ...scope, path: normalized };
}

export function overlaps(a, b) {
  if (a.repo_id !== b.repo_id) return false;
  // Conservatively handle Windows/macOS checkouts even when the current device is Linux.
  const ap = a.path.normalize("NFC").toLowerCase();
  const bp = b.path.normalize("NFC").toLowerCase();
  return ap === bp || (a.kind === "directory" && (ap === "." || bp.startsWith(ap + "/"))) ||
    (b.kind === "directory" && (bp === "." || ap.startsWith(bp + "/")));
}

export const cell = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|").replace(/[<>]/g, "").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
