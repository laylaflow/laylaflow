// ===== Virtual Office — how an AI Employee's work is scored (pure rules, no database) =====
//
// Scores come from facts only: did the step finish or fail, did a reviewer approve, edit or reject the run it
// worked on, did a person give it a thumbs up or down. Nothing here judges the text of an answer.

export type FeedbackKind = 'approved' | 'edited' | 'rejected' | 'thumb_up' | 'thumb_down'
export const FEEDBACK_KINDS: readonly FeedbackKind[] = ['approved', 'edited', 'rejected', 'thumb_up', 'thumb_down']

export interface StepFact { id: string; status: string; startedAt: string }
export interface FeedbackFact { stepId: string; kind: FeedbackKind; createdAt: string }

export interface Score {
  runs: number
  failed: number
  approved: number
  edited: number
  rejected: number
  thumbsUp: number
  thumbsDown: number
  /** Share of runs that finished, 0 to 1, or null with no finished or failed run. */
  completionRate: number | null
  /** Of the runs a reviewer decided on, the share approved without changes, or null with none decided. */
  cleanApprovalRate: number | null
  /** Of the runs a reviewer decided on, the share rejected, or null with none decided. */
  rejectionRate: number | null
}

export type Health = 'not_enough_data' | 'good' | 'attention'
export interface Concern { code: 'rejections' | 'failures' | 'thumbs_down'; message: string }

/** How much evidence is needed before a warning is shown. A warning from two data points would only cause alarm. */
export const MIN_DECISIONS = 5
export const MIN_RUNS = 8
export const MIN_THUMBS = 5
export const REJECTION_WARN_RATE = 0.4
export const FAILURE_WARN_RATE = 0.25
export const THUMBS_DOWN_WARN_RATE = 0.5

const round = (n: number) => Math.round(n * 1000) / 1000

export function scoreFacts(steps: StepFact[], feedback: FeedbackFact[]): Score {
  const ids = new Set(steps.map(s => s.id))
  const count = (kind: FeedbackKind) => feedback.filter(f => f.kind === kind && ids.has(f.stepId)).length
  const finished = steps.filter(s => s.status === 'COMPLETED').length
  const failed = steps.filter(s => s.status === 'FAILED').length
  const approved = count('approved'), edited = count('edited'), rejected = count('rejected')
  const decided = approved + edited + rejected
  return {
    runs: finished + failed, failed, approved, edited, rejected, thumbsUp: count('thumb_up'), thumbsDown: count('thumb_down'),
    completionRate: finished + failed === 0 ? null : round(finished / (finished + failed)),
    cleanApprovalRate: decided === 0 ? null : round(approved / decided),
    rejectionRate: decided === 0 ? null : round(rejected / decided),
  }
}

const pct = (n: number) => `${Math.round(n * 100)}%`

export function assess(score: Score, windowDays: number): { health: Health; concerns: Concern[] } {
  const decided = score.approved + score.edited + score.rejected
  const thumbs = score.thumbsUp + score.thumbsDown
  if (decided < MIN_DECISIONS && score.runs < MIN_RUNS && thumbs < MIN_THUMBS) return { health: 'not_enough_data', concerns: [] }
  const concerns: Concern[] = []
  if (decided >= MIN_DECISIONS && score.rejectionRate !== null && score.rejectionRate >= REJECTION_WARN_RATE) {
    concerns.push({ code: 'rejections', message: `Reviewers rejected ${score.rejected} of the last ${decided} decided runs (${pct(score.rejectionRate)}) in ${windowDays} days.` })
  }
  if (score.runs >= MIN_RUNS && score.completionRate !== null && 1 - score.completionRate >= FAILURE_WARN_RATE) {
    concerns.push({ code: 'failures', message: `${score.failed} of ${score.runs} runs failed (${pct(1 - score.completionRate)}) in ${windowDays} days.` })
  }
  if (thumbs >= MIN_THUMBS && score.thumbsDown / thumbs >= THUMBS_DOWN_WARN_RATE) {
    concerns.push({ code: 'thumbs_down', message: `${score.thumbsDown} of ${thumbs} thumbs were down in ${windowDays} days.` })
  }
  return { health: concerns.length ? 'attention' : 'good', concerns }
}

export interface WeekScore extends Score { weekStart: string }

/** The last `weeks` calendar weeks (Monday start, UTC), oldest first, each scored on its own. */
export function weeklyScores(steps: StepFact[], feedback: FeedbackFact[], now: Date, weeks = 4): WeekScore[] {
  const day = now.getUTCDay() === 0 ? 6 : now.getUTCDay() - 1
  const thisMonday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day)
  const out: WeekScore[] = []
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const from = thisMonday - i * 7 * 86_400_000, to = from + 7 * 86_400_000
    const inWeek = (iso: string) => { const t = Date.parse(iso); return t >= from && t < to }
    const weekSteps = steps.filter(s => inWeek(s.startedAt))
    // A decision belongs to the week the step ran, so a late review does not move the score between weeks.
    const weekFeedback = feedback.filter(f => weekSteps.some(s => s.id === f.stepId))
    out.push({ weekStart: new Date(from).toISOString().slice(0, 10), ...scoreFacts(weekSteps, weekFeedback) })
  }
  return out
}

export const FEEDBACK_REASON_MAX = 300
export function cleanReason(input: unknown): string {
  return typeof input === 'string' ? input.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, FEEDBACK_REASON_MAX) : ''
}

/** Which signal a reviewer's decision gives the agents that worked on the run. Null for a first of two approvals. */
export function kindForDecision(decision: 'approve' | 'edit_approve' | 'reject', awaitingSecondApproval: boolean): FeedbackKind | null {
  if (decision === 'reject') return 'rejected'
  if (awaitingSecondApproval) return null
  return decision === 'edit_approve' ? 'edited' : 'approved'
}

export const AGENT_PAUSED_CODE = 'AGENT_PAUSED'
export function pausedMessage(agentName: string, reason: string | null): string {
  return `${agentName} is paused, so this desk did not run.${reason ? ` Reason: ${reason}.` : ''} An owner or admin can resume ${agentName} from the agent panel.`
}
