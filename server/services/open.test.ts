import { describe, expect, test } from 'bun:test'
import { openerInvocationFor, runLauncher } from './open'

// The launcher is a pure function of the platform, so the macOS branch is
// checked on any host. A file and a directory take the same launcher: the
// launcher itself sends a directory to the file manager.
describe('openerInvocationFor', () => {
  test('macOS opens a file with `open`', () => {
    expect(openerInvocationFor('/Users/someone/notes.txt', 'darwin')).toEqual({
      command: 'open',
      commandArguments: ['/Users/someone/notes.txt'],
    })
  })

  test('macOS opens a directory with `open`, which shows it in Finder', () => {
    expect(openerInvocationFor('/Users/someone/projects', 'darwin')).toEqual({
      command: 'open',
      commandArguments: ['/Users/someone/projects'],
    })
  })

  test('Linux opens a file with `xdg-open`', () => {
    expect(openerInvocationFor('/home/someone/notes.txt', 'linux')).toEqual({
      command: 'xdg-open',
      commandArguments: ['/home/someone/notes.txt'],
    })
  })

  test('Linux opens a directory with `xdg-open`, which hands it to the file manager', () => {
    expect(openerInvocationFor('/home/someone/projects', 'linux')).toEqual({
      command: 'xdg-open',
      commandArguments: ['/home/someone/projects'],
    })
  })

  test('the path is passed as one argument, spaces and all, with no shell in between', () => {
    expect(openerInvocationFor('/home/someone/My Folder; rm -rf ~', 'linux').commandArguments).toEqual(
      ['/home/someone/My Folder; rm -rf ~'],
    )
  })
})

// `runLauncher` judges a launch by the launcher's exit status. These stubs are
// `sh` one-liners standing in for `open`/`xdg-open`; none starts an application.
describe('runLauncher', () => {
  test('a launcher that exits 0 counts as opened', async () => {
    await runLauncher({ command: 'sh', commandArguments: ['-c', 'exit 0'] }, 1500)
  })

  test('a launcher that exits non-zero fails with its status and stderr', async () => {
    // xdg-open exits 3 when no application handles the type.
    const launch = runLauncher(
      { command: 'sh', commandArguments: ['-c', 'echo "no method available" >&2; exit 3'] },
      1500,
    )
    await expect(launch).rejects.toThrow('sh exited with status 3: no method available')
  })

  test('a launcher that exits non-zero without stderr fails with its status', async () => {
    const launch = runLauncher({ command: 'sh', commandArguments: ['-c', 'exit 4'] }, 1500)
    await expect(launch).rejects.toThrow(/^sh exited with status 4$/)
  })

  test('a launcher still running when the window ends counts as opened', async () => {
    const startedAt = performance.now()
    await runLauncher({ command: 'sh', commandArguments: ['-c', 'sleep 2'] }, 100)
    expect(performance.now() - startedAt).toBeLessThan(1000)
  })

  test('a failed launcher whose child keeps stderr open does not hang the request', async () => {
    // The background `sleep` inherits stderr and holds the pipe after `sh` exits.
    const startedAt = performance.now()
    const launch = runLauncher(
      { command: 'sh', commandArguments: ['-c', 'sleep 3 & echo "handler failed" >&2; exit 4'] },
      1500,
    )
    await expect(launch).rejects.toThrow('exited with status 4')
    expect(performance.now() - startedAt).toBeLessThan(1500)
  })

  test('a launcher missing from PATH fails with the spawner message', async () => {
    const launch = runLauncher({ command: 'no-such-launcher-on-path', commandArguments: [] }, 100)
    await expect(launch).rejects.toThrow('no-such-launcher-on-path')
  })
})
