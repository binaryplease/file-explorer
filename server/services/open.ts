// Opens a filesystem path with the operating system's default application —
// the desktop "open" gesture, run on the machine hosting the explorer (a
// local-only, loopback tool, so that machine is the user's own). Each platform
// has its own launcher; the launched process is detached so it outlives the
// request that triggered it. This capability depends only on the platform and
// Bun's process spawner, so per `code-lives-with-dependencies` it lives in its
// own module rather than inside the filesystem service.
//
// A file opens in its default application; a directory opens in the desktop's
// file manager. Both platform launchers decide that from the path itself, so
// one invocation serves both kinds: `open` hands a folder to Finder, and
// `xdg-open` hands it to the handler for the `inode/directory` MIME type, which
// is the desktop's default file manager. On macOS a *package* directory (an
// `.app` bundle) is opened the way a Finder double-click opens it.

export type OpenerInvocation = { command: string; commandArguments: string[] }

// Spawns the platform launcher on one absolute path. Resolves once the launch
// counts as started, rejects with the reason when it failed. The filesystem
// service takes this as a dependency, so tests substitute a recorder and never
// start a real application.
export type LaunchDefaultApplication = (targetAbsolutePath: string) => Promise<void>

// How long a launcher gets to report failure through its exit status. `open`
// and `xdg-open` hand off and exit within milliseconds, `xdg-open` with status
// 3 or 4 when no handler exists or the handler failed. A launcher still running
// after this has started an application in the foreground, which counts as
// success.
export const LAUNCHER_FAILURE_WINDOW_MILLISECONDS = 1500

// Bytes of launcher stderr kept for the failure message. The rest is read and
// dropped, so a long-running application never blocks on a full pipe and never
// loses its stderr reader.
const LAUNCHER_STDERR_LIMIT_BYTES = 2048

// The launcher for one platform, as a pure function of the platform so every
// branch is testable on any host. The target is always an absolute path (the
// filesystem service resolves it first), so it begins with `/` and can never be
// read as a launcher option.
export function openerInvocationFor(
  targetAbsolutePath: string,
  platform: NodeJS.Platform,
): OpenerInvocation {
  switch (platform) {
    case 'darwin':
      return { command: 'open', commandArguments: [targetAbsolutePath] }
    case 'win32':
      // `start` is a cmd builtin; the empty "" is the window-title argument it
      // consumes before the path.
      return { command: 'cmd', commandArguments: ['/c', 'start', '', targetAbsolutePath] }
    default:
      return { command: 'xdg-open', commandArguments: [targetAbsolutePath] }
  }
}

// How long a launcher that already exited non-zero gets for its stderr to
// close. A child it started can inherit the pipe and hold it open; the message
// then uses what arrived so far instead of waiting on that child.
const STDERR_CLOSE_GRACE_MILLISECONDS = 250

// Reads a stream to its end in the background, keeping its first `limitBytes`
// as text in `captured.text`. `closed` settles when the writer closes its end
// or the read fails.
function drainKeepingHead(stream: ReadableStream<Uint8Array>, limitBytes: number) {
  const captured = { text: '' }
  const decoder = new TextDecoder()
  const reader = stream.getReader()
  let keptBytes = 0
  const closed = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        if (keptBytes >= limitBytes) continue
        const keptChunk = value.subarray(0, limitBytes - keptBytes)
        keptBytes += keptChunk.length
        captured.text += decoder.decode(keptChunk, { stream: true })
      }
    } catch {
      // The pipe broke; keep what was read.
    }
  })()
  return { captured, closed }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds))
}

// Runs one launcher invocation. Rejects when it cannot be spawned (Bun throws
// `Executable not found in $PATH` when, for example, `xdg-open` is not
// installed) or when it exits non-zero inside `failureWindowMilliseconds`, with
// the exit status and the head of its stderr. Resolves when it exits zero or is
// still running at the end of the window; the launcher then runs on detached.
export async function runLauncher(
  invocation: OpenerInvocation,
  failureWindowMilliseconds: number,
): Promise<void> {
  const { command, commandArguments } = invocation
  const openerProcess = Bun.spawn([command, ...commandArguments], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  })
  const stderrHead = drainKeepingHead(openerProcess.stderr, LAUNCHER_STDERR_LIMIT_BYTES)
  let windowTimer: ReturnType<typeof setTimeout> | undefined
  const windowElapsed = new Promise<'still-running'>((resolveWindow) => {
    windowTimer = setTimeout(() => resolveWindow('still-running'), failureWindowMilliseconds)
  })
  const outcome = await Promise.race([openerProcess.exited, windowElapsed])
  clearTimeout(windowTimer)
  // Let the launcher run independently — the request no longer waits on it.
  openerProcess.unref()
  if (outcome === 'still-running' || outcome === 0) return
  await Promise.race([stderrHead.closed, delay(STDERR_CLOSE_GRACE_MILLISECONDS)])
  const stderrText = stderrHead.captured.text.trim()
  throw new Error(
    `${command} exited with status ${outcome}` + (stderrText === '' ? '' : `: ${stderrText}`),
  )
}

// Hands the path to this platform's launcher; see `runLauncher`.
export function openPathWithDefaultApplication(targetAbsolutePath: string): Promise<void> {
  return runLauncher(
    openerInvocationFor(targetAbsolutePath, process.platform),
    LAUNCHER_FAILURE_WINDOW_MILLISECONDS,
  )
}
