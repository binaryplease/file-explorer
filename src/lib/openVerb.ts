import type { DirectoryEntry } from '../../shared/filesystem.schema'
import { CONFINEMENT_SHORT_REASON, isConfinementBlocked } from './confinement'

// The context menu's OS "open" verb for one right-clicked target: which label it
// carries, the noun its notices use, and — when it cannot act — why. Per
// `never-hide-a-control` the verb is always offered; an entry it cannot act on
// gets it disabled with `disabledReason` instead of losing it.
export type OpenVerb = {
  key: 'open-file' | 'open-folder'
  label: 'Open file' | 'Open folder'
  noun: 'file' | 'folder'
  disabledReason: string | null
}

const OPEN_FILE_VERB: OpenVerb = {
  key: 'open-file',
  label: 'Open file',
  noun: 'file',
  disabledReason: null,
}

const OPEN_FOLDER_VERB: OpenVerb = {
  key: 'open-folder',
  label: 'Open folder',
  noun: 'folder',
  disabledReason: null,
}

export const NOT_OPENABLE_REASON =
  'only files and folders can be opened — this is a socket, FIFO, device or broken link'

// The root line is the focused directory itself, which the explorer has just
// listed, so it is always an openable folder.
export const ROOT_LINE_OPEN_VERB: OpenVerb = OPEN_FOLDER_VERB

export function openVerbForEntry(entry: DirectoryEntry): OpenVerb {
  // Checked first: an escaping symlink is reported as kind `other` with its
  // target withheld, and its reason is the confinement rule, not the kind.
  if (isConfinementBlocked(entry)) {
    return { ...OPEN_FILE_VERB, disabledReason: CONFINEMENT_SHORT_REASON }
  }
  if (entry.kind === 'directory') return OPEN_FOLDER_VERB
  if (entry.kind === 'file') return OPEN_FILE_VERB
  return { ...OPEN_FILE_VERB, disabledReason: NOT_OPENABLE_REASON }
}

// The transient notice an open leaves behind, in the same register as the copy
// verbs' "Copied path" / "Couldn't copy path". A failure carries the server's
// reason, so an open never fails silently.
export function openNoticeMessage(
  noun: OpenVerb['noun'],
  failureReason: string | null,
): string {
  if (failureReason !== null) return `Couldn't open ${noun}: ${failureReason}`
  return noun === 'folder' ? 'Opened folder in the file manager' : 'Opened file in its default application'
}
