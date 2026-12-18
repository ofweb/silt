import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { PermissionChip } from './AgentPickers'
import { agentPresetRefused, OPENMA } from '../rules'
import { nextPermission } from '../agentState'

afterEach(cleanup)
test('Pi requires an explicit Full access choice and has no weaker modes', () => {
  const choose = vi.fn()
  render(<PermissionChip value="ask_before_commands" fullOnly onChange={choose} />)
  expect(choose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Choose permissions'))
  expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
  fireEvent.click(screen.getByText('Full access'))
  expect(choose).toHaveBeenCalledWith('full_access')
  expect(
    nextPermission(
      'full_access',
      undefined,
      [],
      (id) => agentPresetRefused(OPENMA, undefined, id),
      () => undefined,
    ),
  ).toBeUndefined()
})
test('a workspace cap leaves Pi with no selectable permission', () => {
  const choose = vi.fn()
  render(<PermissionChip value="ask_for_everything" fullOnly refused={() => 'Full access disabled'} onChange={choose} />)
  fireEvent.click(screen.getByText('Choose permissions'))
  fireEvent.click(screen.getByText('Full access'))
  expect(choose).not.toHaveBeenCalled()
})
