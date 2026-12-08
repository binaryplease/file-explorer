import { describe, expect, test } from 'bun:test'
import type { DirectoryEntry } from '../../shared/filesystem.schema'
import { CONFINEMENT_SHORT_REASON } from './confinement'
import {
  NOT_OPENABLE_REASON,
  openActionsForRow,
  openNoticeMessage,
  openVerbForEntry,
  ROOT_LINE_OPEN_VERB,
} from './openVerb'

function entryOf(overrides: Partial<DirectoryEntry>): DirectoryEntry {
  return {
    name: 'entry',
    kind: 'file',
    sizeBytes: null,
    childCount: null,
    isExecutable: false,
    isHidden: false,
    isSymlink: false,
    escapesRoot: false,
    isGitignored: false,
    ...overrides,
  }
}

describe('openVerbForEntry', () => {
  test('a file row offers an enabled "Open file"', () => {
    const openVerb = openVerbForEntry(entryOf({ kind: 'file' }))
    expect(openVerb.label).toBe('Open file')
    expect(openVerb.disabledReason).toBeNull()
  })

  test('a directory row offers an enabled "Open folder"', () => {
    const openVerb = openVerbForEntry(entryOf({ kind: 'directory' }))
    expect(openVerb.label).toBe('Open folder')
    expect(openVerb.disabledReason).toBeNull()
  })

  test('the root line offers an enabled "Open folder"', () => {
    expect(ROOT_LINE_OPEN_VERB.label).toBe('Open folder')
    expect(ROOT_LINE_OPEN_VERB.disabledReason).toBeNull()
  })

  test('an escaping symlink keeps the verb, disabled with the confinement reason', () => {
    const openVerb = openVerbForEntry(entryOf({ kind: 'other', isSymlink: true, escapesRoot: true }))
    expect(openVerb.label).toBe('Open file')
    expect(openVerb.disabledReason).toBe(CONFINEMENT_SHORT_REASON)
  })

  test('a socket, FIFO or broken link keeps the verb, disabled with the kind reason', () => {
    const openVerb = openVerbForEntry(entryOf({ kind: 'other' }))
    expect(openVerb.disabledReason).toBe(NOT_OPENABLE_REASON)
  })
})

describe('openActionsForRow', () => {
  const rootPath = '/home/user/project'

  function summarize(openActions: ReturnType<typeof openActionsForRow>) {
    return openActions.map((openAction) => ({
      key: openAction.key,
      label: openAction.label,
      wirePath: openAction.wirePath,
      disabledReason: openAction.disabledReason,
    }))
  }

  test('a nested file offers "Open file" on itself and "Open folder" on the directory it sits in', () => {
    const openActions = openActionsForRow(entryOf({ name: 'tree.ts' }), 'src/lib/tree.ts', rootPath)
    expect(summarize(openActions)).toEqual([
      { key: 'open-file', label: 'Open file', wirePath: 'src/lib/tree.ts', disabledReason: null },
      { key: 'open-containing-folder', label: 'Open folder', wirePath: 'src/lib', disabledReason: null },
    ])
  })

  test('a file directly under the served root opens the root as its folder', () => {
    const openActions = openActionsForRow(entryOf({ name: 'README.md' }), 'README.md', rootPath)
    expect(openActions.map((openAction) => openAction.wirePath)).toEqual(['README.md', ''])
    expect(openActions[1]?.label).toBe('Open folder')
  })

  test('an escaping symlink keeps "Open file" disabled and opens the folder it sits in, enabled', () => {
    const openActions = openActionsForRow(
      entryOf({ name: 'outside', kind: 'other', isSymlink: true, escapesRoot: true }),
      'links/outside',
      rootPath,
    )
    expect(summarize(openActions)).toEqual([
      {
        key: 'open-file',
        label: 'Open file',
        wirePath: 'links/outside',
        disabledReason: CONFINEMENT_SHORT_REASON,
      },
      { key: 'open-containing-folder', label: 'Open folder', wirePath: 'links', disabledReason: null },
    ])
  })

  test('a socket, FIFO or broken link opens the folder it sits in, enabled', () => {
    const openActions = openActionsForRow(entryOf({ kind: 'other' }), 'run/app.sock', rootPath)
    expect(openActions[0]?.disabledReason).toBe(NOT_OPENABLE_REASON)
    expect(openActions[1]?.wirePath).toBe('run')
    expect(openActions[1]?.disabledReason).toBeNull()
  })

  test('a directory row keeps a single "Open folder" on the directory itself', () => {
    const openActions = openActionsForRow(entryOf({ kind: 'directory', name: 'lib' }), 'src/lib', rootPath)
    expect(summarize(openActions)).toEqual([
      { key: 'open-folder', label: 'Open folder', wirePath: 'src/lib', disabledReason: null },
    ])
  })

  test('a file above the served root, reached unconfined, opens its absolute parent', () => {
    const openActions = openActionsForRow(entryOf({ name: 'notes.txt' }), '/home/user/notes.txt', rootPath)
    expect(openActions[1]?.wirePath).toBe('/home/user')
  })
})

describe('openNoticeMessage', () => {
  test('a failure carries the server reason', () => {
    expect(openNoticeMessage('folder', 'no such entry: gone')).toBe(
      "Couldn't open folder: no such entry: gone",
    )
  })

  test('a success names where the entry went', () => {
    expect(openNoticeMessage('folder', null)).toBe('Opened folder in the file manager')
    expect(openNoticeMessage('file', null)).toBe('Opened file in its default application')
  })
})
