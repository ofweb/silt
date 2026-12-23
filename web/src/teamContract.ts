// Shared by the local team service and the Manager page. Times are Unix milliseconds.
export type Phase = 'draft' | 'planning' | 'proposed' | 'running' | 'paused' | 'review' | 'complete'
export type Stage = 'ready' | 'running' | 'blocked' | 'human' | 'delivered' | 'verified'
export type Role = 'planner' | 'worker' | 'verifier' | 'manager'
export type RunState = 'launching' | 'working' | 'waiting' | 'failed' | 'finished' | 'cancelled'
export interface PlanTask {
  id: string
  title: string
  instructions: string
  depends: string[]
  machine: string
}
export interface TeamTask extends PlanTask {
  stage: Stage
  reason: string
  checkpoint: string
  commit: string
}
export interface Attempt {
  id: string
  role: Role
  inputs?: string[]
  task: string
  machine: string
  agent: string
  thread: string
  base: string
  started: number
  updated: number
  state: RunState
  result: string
  error: string
}
export interface Objective {
  outcome: string
  criteria: string
  limits: string
  notes: string
  agent: string
  verifier: string
  preset: 'ask_before_commands' | 'auto'
  concurrency: number
  minutes: number
  maxAttempts: number
}
export interface Decision {
  id: string
  question: string
  task: string
  answer: string
  created: number
}
export interface Team {
  id: string
  repo: string
  clone: string
  rev: number
  objective: Objective
  phase: Phase
  base: string
  candidate: string
  delivery?: { branch: string; commit: string }
  started: number
  deadline: number
  reviewed: number
  plan: string
  tasks: TeamTask[]
  attempts: Attempt[]
  decisions: Decision[]
  documents: { path: string; revision: string; text: string }[]
  events: { at: number; text: string; thread?: string }[]
  verification: string
  docsReview: string
  briefing: string
  problem: string
}
export type Action =
  | { type: 'save'; objective: Objective }
  | { type: 'plan' }
  | { type: 'abandon'; attempt: string }
  | { type: 'approve'; tasks: PlanTask[] }
  | { type: 'pause' | 'resume' | 'stop' | 'reviewed' | 'refresh' | 'verify' | 'brief' | 'complete' }
  | { type: 'claim' | 'release' | 'retry'; task: string }
  | { type: 'deliver'; task: string; commit: string; evidence: string }
  | { type: 'steer'; task: string; text: string }
  | { type: 'answer'; decision: string; text: string }
  | { type: 'ask'; task: string; text: string }
  | { type: 'extend'; minutes: number; attempts: number }
  | { type: 'checkpoint'; task: string; text: string }
export interface TeamView {
  team: Team | null
  machines: string[]
  now: number
}
export interface Launch {
  id: string
  role: Role
  machine: string
  clone: string
  agent: string
  base: string
  prompt: string
  preset: 'plan' | 'ask_before_commands' | 'auto'
  title: string
  origin: string
}
export interface Observation {
  state: 'working' | 'waiting' | 'failed' | 'finished'
  result: string
  error: string
}
export interface Runtime {
  launch(request: Launch): Promise<string>
  recover?(run: Attempt): Promise<string | null>
  observe(run: Attempt): Promise<Observation>
  steer(run: Attempt, text: string): Promise<void>
  stop(run: Attempt): Promise<void>
  integrate(team: Team): Promise<string>
  deliver?(team: Team): Promise<string>
  verifyDelivery?(team: Team): Promise<void>
  documents(team: Team): Promise<Team['documents']>
  save(team: Team): Promise<void>
  now(): number
}
