// Who may make the server spawn a process. `POST /api/fs/open` launches the
// platform opener on the machine that runs the server, from a request to an
// unauthenticated API, so it must not be reachable from a page on another
// origin. The Host guard (`trusted-host.ts`) does not cover this: a page on any
// site can send a form to `http://localhost:3000`, and the browser sets the
// Host header to `localhost:3000` itself.
//
// Two checks, each enough on its own against a browser:
//
// 1. The body must be `application/json`. A cross-origin page can send
//    `application/x-www-form-urlencoded`, `multipart/form-data` and
//    `text/plain` without a CORS preflight; it cannot send `application/json`
//    without one, and the preflight fails for every Origin outside
//    `EXPLORER_ALLOWED_ORIGINS` because `cors.ts` answers it without headers.
// 2. A request that carries an `Origin` must come from the explorer's own
//    origin or from an Origin listed in `EXPLORER_ALLOWED_ORIGINS`. The
//    browser's `Sec-Fetch-Site` answers "same origin?" where it is sent; where
//    it is not (older browsers), the Origin's host must equal the Host header.
//    In dev the Vite proxy rewrites Host to the API port, so there the browser's
//    `Sec-Fetch-Site: same-origin` is what lets the explorer's own page through.
//
// A request without `Origin` and without `Sec-Fetch-Site` did not come from a
// browser page, and a non-browser peer is outside what this guard can stop (it
// can send any header it likes); the loopback bind is the control for that.

export type LaunchRequestHeaders = {
  contentType: string | null
  origin: string | null
  secFetchSite: string | null
  host: string | null
}

export type LaunchRequestRefusal = { statusCode: 415 | 403; message: string }

// `Sec-Fetch-Site` values that mean the explorer's own page (or the user typing
// a URL) sent the request.
const SAME_ORIGIN_FETCH_SITES = new Set(['same-origin', 'none'])

function mediaTypeOf(contentType: string): string {
  return contentType.split(';')[0]!.trim().toLowerCase()
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host
  } catch {
    // `null` (opaque origins) and malformed values have no host.
    return null
  }
}

function isSameOrigin(headers: LaunchRequestHeaders): boolean {
  if (headers.secFetchSite !== null) return SAME_ORIGIN_FETCH_SITES.has(headers.secFetchSite)
  if (headers.origin === null || headers.host === null) return false
  return originHost(headers.origin) === headers.host.toLowerCase()
}

// Null when the request may launch, otherwise the status and reason to refuse
// it with. Pure, so every branch is testable without a server.
export function launchRequestRefusal(
  headers: LaunchRequestHeaders,
  allowedOrigins: string[],
): LaunchRequestRefusal | null {
  if (headers.contentType === null || mediaTypeOf(headers.contentType) !== 'application/json') {
    return {
      statusCode: 415,
      message: 'this endpoint launches a process and accepts only an application/json body',
    }
  }
  const sentByBrowserPage = headers.origin !== null || headers.secFetchSite !== null
  if (!sentByBrowserPage) return null
  if (headers.origin !== null && allowedOrigins.includes(headers.origin)) return null
  if (isSameOrigin(headers)) return null
  return {
    statusCode: 403,
    message:
      `refusing to launch for a request from another origin (${headers.origin ?? 'unknown'}). ` +
      'Only the explorer itself and origins listed in EXPLORER_ALLOWED_ORIGINS may open entries.',
  }
}

// Factory per `factory-services`: closes over the allowlist so the route asks
// one question of the request.
export function createLaunchRequestGuard(options: { allowedOrigins: string[] }) {
  const { allowedOrigins } = options
  return {
    refusalFor(request: Request): LaunchRequestRefusal | null {
      return launchRequestRefusal(
        {
          contentType: request.headers.get('content-type'),
          origin: request.headers.get('origin'),
          secFetchSite: request.headers.get('sec-fetch-site'),
          host: request.headers.get('host'),
        },
        allowedOrigins,
      )
    },
  }
}
