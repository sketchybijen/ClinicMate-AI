/**
 * Minimal job runner over the `jobs` table.
 *
 * claim() atomically leases due jobs (the claim_jobs SQL function: FOR UPDATE SKIP LOCKED),
 * so the after() hook that runs right after a webhook and the cron route can work at the
 * same time without ever running the same job twice.
 *
 * Failure policy: retry with exponential backoff until max_attempts, then mark the job
 * dead (kept for 30 days for inspection). Handlers can throw PermanentJobError to skip retries.
 */
export interface Job {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;       // already incremented by claim()
  max_attempts: number;
  practice_id: string | null;
}

export interface JobStore {
  claim(limit: number, jobId?: string): Promise<Job[]>;
  complete(jobId: string): Promise<void>;
  /** deadAt=true marks the job dead; otherwise it is retried at runAt. */
  fail(jobId: string, error: string, opts: { runAt: Date; dead: boolean }): Promise<void>;
}

export interface JobContext { attempt: number; maxAttempts: number; isLastAttempt: boolean }
export type JobHandler = (payload: Record<string, unknown>, ctx: JobContext, job: Job) => Promise<unknown>;

export class PermanentJobError extends Error {
  constructor(message: string) { super(message); this.name = "PermanentJobError"; }
}

/** 30s, 60s, 2m, 4m, 8m ... capped at 15 minutes. */
export function backoffMs(attempt: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 15 * 60_000);
}

export interface RunResult { ran: number; completed: number; retried: number; dead: number }

export async function runJobs(opts: {
  store: JobStore;
  handlers: Record<string, JobHandler>;
  limit?: number;
  jobId?: string;
  now?: () => Date;
}): Promise<RunResult> {
  const { store, handlers, limit = 10, jobId, now = () => new Date() } = opts;
  const result: RunResult = { ran: 0, completed: 0, retried: 0, dead: 0 };

  for (const job of await store.claim(limit, jobId)) {
    result.ran++;
    const ctx: JobContext = {
      attempt: job.attempts, maxAttempts: job.max_attempts, isLastAttempt: job.attempts >= job.max_attempts,
    };
    try {
      const handler = handlers[job.type];
      if (!handler) throw new PermanentJobError(`No handler for job type "${job.type}"`);
      await handler(job.payload, ctx, job);
      await store.complete(job.id);
      result.completed++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const dead = err instanceof PermanentJobError || ctx.isLastAttempt;
      await store.fail(job.id, message.slice(0, 1000), { dead, runAt: new Date(now().getTime() + backoffMs(job.attempts)) });
      if (dead) { result.dead++; console.error(`[jobs] ${job.type} ${job.id} dead: ${message}`); }
      else result.retried++;
    }
  }
  return result;
}
