export class RelayError extends Error {
  constructor(code, message, details = {}, options = {}) {
    super(message, options);
    this.name = "RelayError";
    this.code = code;
    this.details = details;
  }
}

export function failure(error) {
  if (error.name === "AbortError") {
    return { ok: false, status: "error", error: { code: "CANCELLED", message: "Relay was interrupted." } };
  }
  return {
    ok: false,
    status: error.code === "CLAIM_CONFLICT" || error.code?.startsWith("STALE_") ? "conflict" : "error",
    error: {
      code: error.code || "INTERNAL_ERROR",
      message: error.message,
      ...(error.details || {}),
    },
  };
}

export function requireThat(condition, code, message, details) {
  if (!condition) throw new RelayError(code, message, details);
}
