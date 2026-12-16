import { createContext, useSyncExternalStore } from 'react'

/** On a phone, the sidebar is a drawer that each page's header opens (ADR 0044). */
export const Drawer = createContext<{ open: boolean; toggle: () => void } | null>(null)

const PHONE = '(max-width: 767px)'
const WIDE = '(min-width: 1280px)'

function matches(query: string, fallback: boolean): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return fallback
  return window.matchMedia(query).matches
}

function useMedia(query: string, fallback: boolean): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = window.matchMedia?.(query)
      list?.addEventListener('change', changed)
      return () => list?.removeEventListener('change', changed)
    },
    () => matches(query, fallback),
    () => fallback,
  )
}

/** A phone's width, where the shell folds into one column. */
export function phone(): boolean {
  return matches(PHONE, false)
}

/** Whether the window is a phone's width, following it as it changes. */
export function usePhone(): boolean {
  return useMedia(PHONE, false)
}

/** Desktop width (`lg`), where full tables show every column. */
export function useWide(): boolean {
  return useMedia(WIDE, true)
}
