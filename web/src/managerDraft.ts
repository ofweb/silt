type Brief = { project: string; prompt: string; managerOrigin: string; title?: string }

export interface ManagerDraft extends Brief {
  token: string
  backend?: string
  started: (thread: string) => void
}

// Keep just the latest handoff in this tab. The URL can go into history or
// a copied link without taking the project brief or a reusable action with it.
let pending: ManagerDraft | undefined

export function prepareManagerDraft(brief: Brief, onStarted: (thread: string) => void): string {
  const backend = window.__siltBackend
  const token = 'm' + crypto.getRandomValues(new Uint32Array(4)).join('-')
  pending = {
    ...brief,
    token,
    backend,
    started(thread) {
      if (pending?.token === token) pending = undefined
      onStarted(thread)
    },
  }
  return token
}

export function managerDraft(token: string, project: string | undefined) {
  return pending?.token === token && pending.project === project && pending.backend === window.__siltBackend ? pending : undefined
}
