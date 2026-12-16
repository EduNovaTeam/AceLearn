import { describe, expect, it, vi } from 'vitest'
import { nativeDocumentInbox } from '../src/lib/learning/native-inbox.js'

function fixture(entries = []) {
  const pending = [...entries]
  const dependencies = {
    list: vi.fn(async () => [...pending]),
    read: vi.fn(async () => new Blob(['# Notes'])),
    acknowledge: vi.fn(async id => { pending.splice(pending.findIndex(item => item.id === id), 1) }),
    open: vi.fn(async () => {}),
    onError: vi.fn(),
  }
  return { pending, dependencies, inbox: nativeDocumentInbox(dependencies) }
}
const entry = id => ({ id, name: '中文 课件.md', path: '/course/中文 课件.md', url: '/api/native-open/' + id })

describe('native document inbox', () => {
  it('opens two explicit requests for the same path separately and acknowledges each', async () => {
    const { dependencies, inbox, pending } = fixture([entry('a'), entry('b')])
    expect(await inbox.drain()).toBe(true)
    expect(dependencies.open.mock.calls.map(call => call[1].id)).toEqual(['a', 'b'])
    expect(pending).toEqual([])
    expect(await inbox.drain()).toBe(false)
  })

  it('reports an unreadable file but still opens the remaining files', async () => {
    const { dependencies, inbox, pending } = fixture([entry('a'), entry('b')])
    dependencies.read.mockRejectedValueOnce(new Error('unreadable'))
    await inbox.drain()
    expect(dependencies.onError).toHaveBeenCalledWith(expect.any(Error), entry('a'))
    expect(dependencies.open.mock.calls.map(call => call[1].id)).toEqual(['b'])
    expect(pending).toEqual([])
  })

  it('keeps notifications arriving while the current file is still being read', async () => {
    const { dependencies, inbox, pending } = fixture([entry('a')])
    let release
    dependencies.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const first = inbox.drain()
    await Promise.resolve()
    pending.push(entry('b'))
    const second = inbox.drain()
    expect(second).toBe(first)
    release(new Blob(['a']))
    await second
    expect(dependencies.open.mock.calls.map(call => call[1].id)).toEqual(['a', 'b'])
    expect(pending).toEqual([])
  })

  it('coalesces a burst of payload-free notifications while the first queue snapshot is in flight', async () => {
    const { dependencies, inbox, pending } = fixture([entry('first')])
    const initial = inbox.drain()
    const ids = ['a', 'b', 'c', 'd']
    for (const id of ids) {
      pending.push(entry(id))
      void inbox.drain()
    }
    await initial
    expect(dependencies.open.mock.calls.map(call => call[1].id)).toEqual(['first', ...ids])
    expect(dependencies.list).toHaveBeenCalledTimes(2)
    expect(pending).toEqual([])
  })

  it('retries a failed acknowledgement without creating the already opened session again', async () => {
    const { dependencies, inbox, pending } = fixture([entry('a')])
    dependencies.acknowledge.mockRejectedValueOnce(new Error('ack failed'))
    await inbox.drain()
    await inbox.drain()
    expect(dependencies.open).toHaveBeenCalledTimes(1)
    expect(dependencies.acknowledge).toHaveBeenCalledTimes(2)
    expect(pending).toEqual([])
  })

  it('does not open or acknowledge a late read after the renderer is disposed', async () => {
    const { dependencies, inbox, pending } = fixture([entry('a')])
    let release
    dependencies.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const draining = inbox.drain()
    await Promise.resolve()
    inbox.dispose()
    release(new Blob(['late']))
    await draining
    expect(dependencies.open).not.toHaveBeenCalled()
    expect(dependencies.acknowledge).not.toHaveBeenCalled()
    expect(pending).toEqual([entry('a')])
  })
})
