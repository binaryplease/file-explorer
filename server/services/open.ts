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

// Spawns the platform launcher on one absolute path. The filesystem service
// takes this as a dependency, so tests substitute a recorder and never start a
// real application.
export type LaunchDefaultApplication = (targetAbsolutePath: string) => void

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

// Hands the path to the platform launcher and returns immediately. Throws when
// the launcher can't be spawned (Bun throws `Executable not found in $PATH`
// when, for example, `xdg-open` is not installed); the caller translates that
// into a request failure that carries the message.
export function openPathWithDefaultApplication(targetAbsolutePath: string): void {
  const { command, commandArguments } = openerInvocationFor(targetAbsolutePath, process.platform)
  const openerProcess = Bun.spawn([command, ...commandArguments], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  })
  // Let the launcher run independently — we neither wait for nor block on it.
  openerProcess.unref()
}
