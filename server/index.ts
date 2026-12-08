import { join, resolve } from 'node:path'
import { Elysia } from 'elysia'
import { openapi } from '@elysiajs/openapi'
import { z } from 'zod/v4'
import { additionalAllowedHosts, allowedOrigins, config, isDev } from './config'
import { createTrustedHostGuard } from './services/trusted-host'
import { createCorsPolicy } from './services/cors'
import { createPublicOriginResolver } from './services/public-origin'
import { resolveClientAssetPath } from './services/client-asset-path'
import { createBindExposurePolicy } from './services/bind-exposure'
import { listenWithStrategy } from './services/listen'
import {
  DiscoveryDocSchema,
  HealthResponseSchema,
  StatusResponseSchema,
} from './routes/discovery.schema'
import { createFilesystemRoutes } from './routes/filesystem'
import { createPreviewRoutes } from './routes/preview'
import { filesystemService, previewService } from './services/instances'

const SERVICE_NAME = 'file-explorer'
const SERVICE_VERSION = '0.1.0'

// Captured once at module load, so `/api/status` can report how long this
// process has been serving. Reported as an ISO string and a derived uptime.
const processStartedAt = new Date()

// The port this process actually bound. In `auto` strategy the server may walk
// past a busy PORT, so the requested config.PORT is not necessarily the real
// one — status and the startup banner must report what was bound. Set the
// moment `listenWithStrategy` returns, below.
let boundPort = config.PORT

const trustedHostGuard = createTrustedHostGuard({ additionalAllowedHosts })
// Cross-origin read access for the deliberate embedding seam — empty allowlist
// (the default) means no CORS at all. See services/cors.ts.
const corsPolicy = createCorsPolicy({ allowedOrigins })
// The `discovery-routes` URLs are absolute, so they name an origin. The
// forwarded-* headers only get a say where the operator acknowledged a proxy —
// see services/public-origin.ts.
const publicOriginResolver = createPublicOriginResolver({ additionalAllowedHosts })

const app = new Elysia()
  // Answer only for the names this server is actually reachable under. Runs
  // before routing, so it covers every endpoint including the static client —
  // a rebound origin must not get a single byte. See services/trusted-host.ts
  // for why this, and not path confinement, is the control that matters here.
  .onRequest(({ request, set }) => {
    if (trustedHostGuard.isTrusted(request.headers.get('host'))) return
    set.status = 421
    return {
      error:
        'refusing to answer for this Host. file-explorer serves loopback origins only; ' +
        'set EXPLORER_ALLOWED_HOSTS to serve another name deliberately.',
    }
  })
  // CORS preflight for the embedding seam. Runs after the Host guard (a rebound
  // Host is already refused above) and before routing — there are no OPTIONS
  // routes, so a preflight from an allowed Origin is answered here with 204 +
  // the CORS headers. A preflight from an unlisted Origin gets no headers and
  // the browser blocks the follow-up request, as designed.
  .onRequest(({ request, set }) => {
    if (request.method !== 'OPTIONS') return
    const corsHeaders = corsPolicy.headersFor(request.headers.get('origin'))
    set.headers = { ...set.headers, ...corsHeaders }
    set.status = 204
    return ''
  })
  // Reflect the CORS allow-origin header onto every actual response for an
  // allowed Origin (a no-op for same-origin/unlisted requests, which carry no
  // Origin or an unlisted one).
  .onAfterHandle(({ request, set }) => {
    const corsHeaders = corsPolicy.headersFor(request.headers.get('origin'))
    for (const [headerName, headerValue] of Object.entries(corsHeaders)) {
      set.headers[headerName] = headerValue
    }
  })
  // `discovery-routes`: human docs at /api/docs, machine spec at
  // /api/openapi.json.
  .use(
    openapi({
      path: '/api/docs',
      specPath: '/api/openapi.json',
      // The plugin embeds `specPath` minus its leading `/`, which would resolve
      // to `/api/api/openapi.json` from `/api/docs`. Pin the absolute path.
      scalar: { url: '/api/openapi.json' },
      // Zod v4 ships its own JSON-Schema converter; wire it in explicitly.
      mapJsonSchema: { zod: z.toJSONSchema },
      documentation: {
        info: {
          title: 'File Explorer API',
          version: SERVICE_VERSION,
          description:
            'A high-speed Bun file explorer. Browse a served filesystem.\n\n' +
            'Discovery entrypoint: `GET /api`.',
        },
        tags: [
          { name: 'system', description: 'Discovery, liveness, and metadata endpoints.' },
          { name: 'filesystem', description: 'Browsing the served filesystem.' },
        ],
      },
    }),
  )
  // `discovery-routes`: GET /api returns the discovery document. Always JSON,
  // never a redirect to /api/docs. URLs must be absolute.
  .get(
    '/api',
    ({ request }) => {
      const origin = publicOriginResolver.forRequest(request)
      return {
        name: SERVICE_NAME,
        version: SERVICE_VERSION,
        docs: `${origin}/api/docs`,
        openapi: `${origin}/api/openapi.json`,
        health: `${origin}/api/health`,
      }
    },
    {
      response: { 200: DiscoveryDocSchema },
      detail: {
        tags: ['system'],
        summary: 'API discovery',
        description:
          'Canonical discovery entrypoint. Returns a JSON document naming the docs, OpenAPI spec, and liveness probe. No auth required.',
      },
    },
  )
  .get('/api/health', () => ({ ok: true }) as const, {
    response: { 200: HealthResponseSchema },
    detail: {
      tags: ['system'],
      summary: 'Liveness probe',
      description: 'Returns `{ ok: true }` when the server is up. No auth required.',
    },
  })
  // `daemon-lifecycle`: the operational snapshot the CLI's `status` view
  // renders. Distinct from /api/health (liveness only) — this reports the
  // served root, uptime, and process identity so a background daemon is fully
  // inspectable.
  .get(
    '/api/status',
    () => {
      const now = new Date()
      return {
        name: SERVICE_NAME,
        version: SERVICE_VERSION,
        pid: process.pid,
        uptimeSeconds: Math.max(0, Math.round((now.getTime() - processStartedAt.getTime()) / 1000)),
        startedAt: processStartedAt.toISOString(),
        host: config.HOST,
        port: boundPort,
        root: config.EXPLORER_ROOT,
        confined: config.EXPLORER_CONFINE,
      }
    },
    {
      response: { 200: StatusResponseSchema },
      detail: {
        tags: ['system'],
        summary: 'Operational status',
        description:
          'Served root, uptime, and process identity of the running server. Rendered by ' +
          '`file-explorer status`. No auth required.',
      },
    },
  )
  .use(
    createFilesystemRoutes({
      filesystemService,
      // Per-listing timing to stdout only when asked for; the Server-Timing
      // header carries the same numbers on every listing either way.
      listingTimingLog: config.EXPLORER_TIMING ? (line) => console.log(line) : null,
      // The embedding seam's Origins may also open entries; nobody else may.
      allowedOrigins,
    }),
  )
  .use(createPreviewRoutes({ previewService }))

// In production the built client is served from dist/client (this file runs as
// dist/server/index.js, so the client sits one directory over). In dev, Vite
// serves it on :5173 and proxies /api here.
if (!isDev) {
  const clientDirectory = resolve(import.meta.dir, '../client')
  app.get('/*', async ({ request }) => {
    // null = malformed percent-encoding or a path escaping dist/client; both
    // take the fallback rather than throwing a 500 (services/client-asset-path).
    const assetPath = resolveClientAssetPath({ requestUrl: request.url, clientDirectory })
    if (assetPath !== null) {
      const assetFile = Bun.file(assetPath)
      if (await assetFile.exists()) return assetFile
    }
    // SPA fallback: any non-asset path renders the explorer shell.
    return Bun.file(join(clientDirectory, 'index.html'))
  })
}

// Binding a non-loopback address publishes an unauthenticated filesystem API,
// so it is a fatal startup error unless the operator named the served hosts
// (docs/requirements/100-loopback-only-service.md). Decided once, here, before
// we ever bind — never per request.
createBindExposurePolicy().enforce({
  bindHost: config.HOST,
  additionalAllowedHosts,
  isConfined: config.EXPLORER_CONFINE,
})

// Bind the listen port. `strict` (the default, and every direct launch) fails
// loudly on a conflict (`fail-loud-ports`); `auto` (the CLI's opt-in) walks to
// a free port in-process, announcing each skip, so many instances coexist on
// distinct ports. The bind stays exclusive either way (no SO_REUSEPORT). See
// services/listen.ts.
boundPort = listenWithStrategy(app, {
  host: config.HOST,
  requestedPort: config.PORT,
  strategy: config.EXPLORER_PORT_STRATEGY,
  isDev,
  announce: (skippedPort) =>
    console.log(`port ${skippedPort} is in use — trying ${skippedPort + 1}`),
})

// Hand the actually-bound port back to whoever launched us (the CLI) the moment
// we are listening, so an auto-assigned port needs no stdout parsing.
if (config.EXPLORER_READY_FILE) {
  await Bun.write(config.EXPLORER_READY_FILE, String(boundPort))
}

const localBase = `http://${config.HOST}:${boundPort}`
console.log(`file-explorer running at ${localBase}`)
console.log(
  `Serving ${config.EXPLORER_ROOT} ` +
    (config.EXPLORER_CONFINE
      ? '(confined: paths escaping the root are refused)'
      : '(unconfined: the root is the starting anchor, not a boundary)'),
)
console.log('Discovery')
console.log(`  docs:      ${localBase}/api/docs`)
console.log(`  openapi:   ${localBase}/api/openapi.json`)
console.log(`  discovery: ${localBase}/api`)
