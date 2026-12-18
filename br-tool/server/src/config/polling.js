// Health poller timing (AGENTS.md 3.2). A /health probe is abandoned after this long, and the poll
// interval must be longer so one tick never overlaps the next. Not a classification threshold.
export const POLL_TIMEOUT_MS = 800;
