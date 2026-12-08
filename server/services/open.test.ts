import { describe, expect, test } from 'bun:test'
import { openerInvocationFor } from './open'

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
