import { z } from 'zod/v4'

// Shared seam schema (`zod-single-source`): the Elysia route validates
// responses with these, and the client parses fetched payloads through the very
// same objects.

export const EntryKindSchema = z.enum(['directory', 'file', 'other'])
export type EntryKind = z.infer<typeof EntryKindSchema>

export const DirectoryEntrySchema = z.object({
  name: z.string().describe('Entry basename within its parent directory.'),
  kind: EntryKindSchema.default('file').describe(
    'What the entry is after following symlinks. `other` covers sockets, FIFOs, and broken links.',
  ),
  sizeBytes: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .default(null)
    .describe('File size in bytes. Null for directories and `other` entries.'),
  childCount: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .default(null)
    .describe(
      'Number of entries inside a directory. Always null on the wire: counting costs one ' +
        '`readdir` per subdirectory, so it is enrichment served by `GET /api/fs/child-counts` ' +
        'after the listing, which a client merges in by name. Null for files, unreadable ' +
        'directories and not-yet-counted directories alike.',
    ),
  isExecutable: z.boolean().default(false).describe('True when any execute bit is set on a file.'),
  isHidden: z.boolean().default(false).describe('True for dot-files.'),
  isSymlink: z.boolean().default(false).describe('True when the entry itself is a symlink.'),
  escapesRoot: z
    .boolean()
    .default(false)
    .describe(
      'True when the entry is a symlink whose target resolves outside the served root. Such ' +
        'entries are listed rather than hidden, but everything about their target is withheld ' +
        '(kind `other`, null size and child count) and every attempt to list, read, preview, or ' +
        'open them is refused with 403.',
    ),
  isGitignored: z
    .boolean()
    .default(false)
    .describe(
      'True when a `.gitignore` rule between the served root and the entry excludes it ' +
        '(the `.git` directory itself counts as ignored).',
    ),
})
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>

export const DirectoryListingSchema = z.object({
  rootPath: z.string().describe('Absolute path of the served root on the local machine.'),
  relativePath: z
    .string()
    .describe('Listed directory, relative to the served root. Empty string for the root itself.'),
  entries: z.array(DirectoryEntrySchema).default([]).describe('Directory entries, unsorted.'),
  confined: z
    .boolean()
    .default(true)
    .describe(
      'True when the served root is a security boundary: paths escaping it are refused, so the ' +
        'client must not offer navigation above the root. False when the root is only a display ' +
        'anchor (local-machine unconfined mode) and the parent filesystem is reachable. Defaults ' +
        'to true so a client that cannot read this flag treats the root as a boundary (fail-safe).',
    ),
})
export type DirectoryListing = z.infer<typeof DirectoryListingSchema>

export const ChildCountSchema = z.object({
  name: z.string().describe('Basename of a subdirectory within the counted directory.'),
  childCount: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .default(null)
    .describe('Number of entries inside it. Null when it could not be read.'),
})
export type ChildCount = z.infer<typeof ChildCountSchema>

// An array of named counts rather than a name-keyed record: a directory entry
// may legally be called `__proto__`, and no client should have to parse that
// as an object key.
export const DirectoryChildCountsSchema = z.object({
  relativePath: z
    .string()
    .describe('Counted directory, addressed exactly as `GET /api/fs/list` addresses it.'),
  childCounts: z
    .array(ChildCountSchema)
    .default([])
    .describe(
      'One count per subdirectory (a symlink to a directory included). Files, other entries ' +
        'and symlinks escaping the served root are absent.',
    ),
})
export type DirectoryChildCounts = z.infer<typeof DirectoryChildCountsSchema>

export const ListDirectoryQuerySchema = z.object({
  path: z
    .string()
    .default('')
    .describe('Directory to list, relative to the served root. Defaults to the root itself.'),
})
export type ListDirectoryQuery = z.infer<typeof ListDirectoryQuerySchema>

export const ReadFileQuerySchema = z.object({
  path: z
    .string()
    .default('')
    .describe('File to serve, relative to the served root.'),
})
export type ReadFileQuery = z.infer<typeof ReadFileQuerySchema>

export const OpenEntryRequestSchema = z.object({
  path: z
    .string()
    .default('')
    .describe(
      'File or directory to open, relative to the served root. A file opens in its OS default ' +
        'application, a directory in the OS file manager. Empty string is the root itself.',
    ),
})
export type OpenEntryRequest = z.infer<typeof OpenEntryRequestSchema>

export const OpenedEntryKindSchema = z.enum(['file', 'directory'])
export type OpenedEntryKind = z.infer<typeof OpenedEntryKindSchema>

export const OpenEntryResultSchema = z.object({
  opened: z
    .boolean()
    .default(false)
    .describe('True once the OS launcher was spawned for the entry.'),
  path: z.string().default('').describe('The opened entry, relative to the served root.'),
  kind: OpenedEntryKindSchema.default('file').describe(
    'What was opened: `file` went to its default application, `directory` to the file manager.',
  ),
})
export type OpenEntryResult = z.infer<typeof OpenEntryResultSchema>

export const FilesystemErrorSchema = z.object({
  error: z.string().describe('Human-readable reason the listing failed.'),
})
export type FilesystemError = z.infer<typeof FilesystemErrorSchema>
