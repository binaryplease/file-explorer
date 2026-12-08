import { describe, expect, test } from 'bun:test'
import type { DirectoryEntry } from '../../shared/filesystem.schema'
import { CONFINEMENT_SHORT_REASON } from './confinement'
import {
  NOT_OPENABLE_REASON,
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
