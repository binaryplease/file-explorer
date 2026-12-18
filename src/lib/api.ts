import {
  DirectoryChildCountsSchema,
  DirectoryListingSchema,
  FilesystemErrorSchema,
  OpenEntryResultSchema,
  type DirectoryChildCounts,
  type DirectoryListing,
  type OpenEntryResult,
} from '../../shared/filesystem.schema'
import { PreviewSchema, type Preview } from '../../shared/preview.schema'
import { SearchSubtreeResultSchema, type SearchSubtreeResult } from '../../shared/search.schema'
import { withApiBase } from './apiBase'

// The client-side seam to the server: fetch and parse through the same Zod
// schemas the routes validate with (`zod-single-source`).
//
// Every request is built from a `baseUrl` the caller threads in (from
// `useApiBase()`): '' keeps the request same-origin (the standalone app), an
// absolute origin points it at a separately-running explorer server (the
// embedded surface). The base is a parameter, not a module global, so the
// functions stay pure and testable and two mounts could target two servers.

async function parseErrorResponse(response: Response, fallbackLabel: string): Promise<never> {
  const payload: unknown = await response.json().catch(() => null)
  const parsedError = FilesystemErrorSchema.safeParse(payload)
  throw new Error(
    parsedError.success
      ? parsedError.data.error
      : `${fallbackLabel} failed with status ${response.status}`,
  )
}

// "Opening" an entry asks the server to hand it to the OS launcher on the host
// machine (a local-only, loopback tool, so that's the user's own machine): a
// file goes to its default application, a directory to the file manager — the
// desktop double-click gesture, not an in-browser navigation. A refusal or a
// missing launcher rejects with the server's reason.
export async function openEntryWithDefaultApplication(
  baseUrl: string,
  relativePath: string,
): Promise<OpenEntryResult> {
  const response = await fetch(withApiBase(baseUrl, '/api/fs/open'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: relativePath }),
  })
  if (!response.ok) return parseErrorResponse(response, 'open')
  return OpenEntryResultSchema.parse(await response.json())
}

export async function fetchDirectoryListing(
  baseUrl: string,
  relativePath: string,
): Promise<DirectoryListing> {
  const response = await fetch(
    withApiBase(baseUrl, `/api/fs/list?path=${encodeURIComponent(relativePath)}`),
  )
  if (!response.ok) return parseErrorResponse(response, 'listing')
  return DirectoryListingSchema.parse(await response.json())
}

export type ChildCountsRequestOptions = {
  baseUrl: string
  relativePath: string
  abortSignal: AbortSignal
}

// Child counts are enrichment, not navigation: the listing lands without them,
// and the caller fires this after the tree has painted and aborts it when the
// user navigates away — which stops the counting server-side too.
export async function fetchChildCounts(
  options: ChildCountsRequestOptions,
): Promise<DirectoryChildCounts> {
  const { baseUrl, relativePath, abortSignal } = options
  const response = await fetch(
    withApiBase(baseUrl, `/api/fs/child-counts?path=${encodeURIComponent(relativePath)}`),
    { signal: abortSignal },
  )
  if (!response.ok) return parseErrorResponse(response, 'child counts')
  return DirectoryChildCountsSchema.parse(await response.json())
}

export type PreviewRequestOptions = {
  baseUrl: string
  relativePath: string
  // The reader's opt-in, from the panel's truncation notice: read the whole file
  // (up to the server's full-read ceiling) instead of the cheap first window.
  // False for every preview the tree triggers by itself.
  fullText: boolean
  abortSignal: AbortSignal
}

// Preview is enrichment, not navigation: the caller fires it after the tree has
// painted and aborts it the moment the selection moves on.
export async function fetchPreview(options: PreviewRequestOptions): Promise<Preview> {
  const { baseUrl, relativePath, fullText, abortSignal } = options
  const searchParams = new URLSearchParams({ path: relativePath, fullText: String(fullText) })
  const response = await fetch(withApiBase(baseUrl, `/api/fs/preview?${searchParams.toString()}`), {
    signal: abortSignal,
  })
  if (!response.ok) return parseErrorResponse(response, 'preview')
  return PreviewSchema.parse(await response.json())
}

export type PageSourceRequestOptions = {
  baseUrl: string
  relativePath: string
  abortSignal: AbortSignal
}

// The whole text of an HTML file, for the rendered page. It comes from the raw
// endpoint because a preview response is bounded and would cut the page. The
// response's `attachment` disposition applies to navigations only, so a fetch
// reads the bytes. They are decoded as UTF-8, like a preview.
export async function fetchPageSource(options: PageSourceRequestOptions): Promise<string> {
  const { baseUrl, relativePath, abortSignal } = options
  const response = await fetch(
    withApiBase(baseUrl, `/api/fs/raw?path=${encodeURIComponent(relativePath)}`),
    { signal: abortSignal },
  )
  if (!response.ok) return parseErrorResponse(response, 'page')
  return response.text()
}

export type SearchRequestOptions = {
  baseUrl: string
  relativePath: string
  pattern: string
  showHidden: boolean
  showGitignored: boolean
  limit: number
  abortSignal: AbortSignal
}

export async function fetchSearchResult(options: SearchRequestOptions): Promise<SearchSubtreeResult> {
  const searchParams = new URLSearchParams({
    path: options.relativePath,
    pattern: options.pattern,
    showHidden: String(options.showHidden),
    showGitignored: String(options.showGitignored),
    limit: String(options.limit),
  })
  const response = await fetch(
    withApiBase(options.baseUrl, `/api/fs/search?${searchParams.toString()}`),
    { signal: options.abortSignal },
  )
  if (!response.ok) return parseErrorResponse(response, 'search')
  return SearchSubtreeResultSchema.parse(await response.json())
}
