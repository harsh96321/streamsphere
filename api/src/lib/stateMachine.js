// Mirrors job_transitions in the database; the DB trigger is the final authority.
export const JOB_TRANSITIONS = {
  queued: ['running'],
  running: ['succeeded', 'failed', 'queued'],
  failed: ['queued', 'dead'],
  dead: ['queued'], // controlled recovery: operator requeue
  succeeded: [],
};
export const canTransition = (from, to) => (JOB_TRANSITIONS[from] ?? []).includes(to);

export const backoffSeconds = (attempts) => Math.min(30 * 2 ** Math.max(0, attempts - 1), 900);

/** Decide the next job state after a failed attempt. attempts already includes the attempt that just failed. */
export function afterFailure(job, now, error) {
  const message = String(error ?? 'unknown error').slice(0, 500);
  if (job.attempts >= job.max_attempts) return { status: 'dead', last_error: message, run_after: null };
  return { status: 'queued', last_error: message, run_after: new Date(now.getTime() + backoffSeconds(job.attempts) * 1000) };
}
