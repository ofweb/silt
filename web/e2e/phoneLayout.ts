import { type Page, expect } from '@playwright/test'

/**
 * Geometric checks that catch collapsed columns, overlapping headers, ghost
 * `colSpan` columns, and page overflow even when a screenshot baseline is
 * freshly recorded (so a broken phone layout can never be blessed into a
 * snapshot).
 */
export async function assertCleanTables(page: Page) {
  const issues = await page.evaluate(() => {
    const problems: string[] = []
    const visible = (el: Element): boolean => {
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return false
      const rect = el.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }
    const textBounds = (el: Element): { left: number; right: number } | null => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let left = Infinity
      let right = -Infinity
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        const rect = range.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) continue
        left = Math.min(left, rect.left)
        right = Math.max(right, rect.right)
      }
      return left <= right ? { left, right } : null
    }

    for (const table of document.querySelectorAll('table')) {
      if (table.getAttribute('role') === 'grid' || !visible(table)) continue
      const tableRect = table.getBoundingClientRect()
      const headerRow = table.querySelector('thead tr')
      const headers = headerRow ? [...headerRow.children].filter(visible) : []
      if (headers.length === 0) continue

      const cols = table.querySelectorAll(':scope > colgroup > col')
      if (cols.length > 0 && cols.length !== headers.length) {
        problems.push(`colgroup has ${cols.length} <col> elements for ${headers.length} visible headers`)
      }

      const headerBoxes = headers.map((th) => ({
        label: th.textContent?.trim() ?? '',
        bounds: textBounds(th),
      }))
      for (let i = 1; i < headerBoxes.length; i++) {
        const prev = headerBoxes[i - 1]!
        const next = headerBoxes[i]!
        if (prev.bounds && next.bounds && prev.bounds.right > next.bounds.left + 1) {
          problems.push(
            `table headers "${prev.label}" (right=${Math.round(prev.bounds.right)}) and "${next.label}" (left=${Math.round(next.bounds.left)}) overlap`,
          )
        }
      }

      const fixed = getComputedStyle(table).tableLayout === 'fixed'
      for (const row of table.querySelectorAll('tbody tr')) {
        if (!visible(row)) continue
        const cells = [...row.children].filter(visible) as HTMLTableCellElement[]
        if (cells.length === 0) continue
        const span = cells.reduce((total, cell) => total + (cell.colSpan || 1), 0)
        if (span > headers.length) {
          problems.push(`tbody row spans ${span} columns in a ${headers.length}-column table`)
        }
        const last = cells.at(-1)!
        if (fixed && row.textContent?.trim() && tableRect.right - last.getBoundingClientRect().right > 2) {
          problems.push(
            `tbody row ends ${Math.round(tableRect.right - last.getBoundingClientRect().right)}px short of table right edge`,
          )
        }
        for (const cell of cells) {
          for (const link of cell.querySelectorAll('a')) {
            const label = link.textContent?.trim() ?? ''
            if (label.length < 4 || !visible(link)) continue
            const rect = link.getBoundingClientRect()
            if (rect.width < 40) {
              problems.push(`link "${label.slice(0, 24)}" collapsed to ${Math.round(rect.width)}px wide`)
            }
          }
        }
      }
    }
    return problems
  })
  expect(issues, `table layout issues:\n${issues.join('\n')}`).toEqual([])
}

/** Verifies the page itself doesn't overflow the viewport horizontally at phone width. */
export async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement
    return Math.max(0, doc.scrollWidth - window.innerWidth)
  })
  expect(overflow, `page overflows viewport horizontally by ${overflow}px`).toBeLessThanOrEqual(1)
}
