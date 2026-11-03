// Process-local diagnostics. Restarts reset these counters; never present them as a durable audit.
const health = { process_started_at: new Date().toISOString(), writes: 0, failures: 0, last_success_at: null as string | null, last_failure_at: null as string | null };

export async function trackRecording(write: () => PromiseLike<unknown>): Promise<void> {
  try {
    await write();
    health.writes += 1;
    health.last_success_at = new Date().toISOString();
  } catch (error) {
    health.failures += 1;
    health.last_failure_at = new Date().toISOString();
    throw error;
  }
}

export function recordingHealth() {
  return { ...health, status: health.failures ? "incomplete" as const : "no_failure_observed" as const };
}
