import { token } from './api'
import type { Action, TeamView } from './teamContract'

export class TeamApiError extends Error {
  readonly status: number
  readonly unavailable: boolean

  constructor(message: string, status: number, unavailable = false) {
    super(message)
    this.status = status
    this.unavailable = unavailable
  }
}

async function request(path: string, options: RequestInit): Promise<TeamView> {
  const response = await fetch(path, {
    cache: 'no-store',
    ...options,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token()}`,
      'X-Silt-Request': '1',
      ...options.headers,
    },
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const unavailable = [404, 405, 501, 502, 503, 504].includes(response.status)
    throw new TeamApiError(
      typeof data?.error === 'string' ? data.error : `Team service returned HTTP ${response.status}.`,
      response.status,
      unavailable,
    )
  }
  if (!data || !Array.isArray(data.machines) || typeof data.now !== 'number' || !('team' in data)) {
    throw new TeamApiError('Team service is unavailable.', response.status, true)
  }
  return data as TeamView
}

export const teamApi = {
  get(repo: string, signal?: AbortSignal) {
    return request(`/team?${new URLSearchParams({ repo })}`, { signal })
  },
  post(repo: string, rev: number, action: Action) {
    return request('/team', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo, rev, action }),
    })
  },
}
