import { describe, expect, it } from 'vitest'
import { BYTES_PER_SEC, meterStep, Ring, rms } from '../src/ring'

const bytes = (n: number, value: number) => new Uint8Array(n).fill(value)

function tone(amplitude: number, samples = 1600): Uint8Array {
  const pcm = new Uint8Array(samples * 2)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < samples; i++) view.setInt16(i * 2, Math.sin(i / 5) * amplitude * 32767, true)
  return pcm
}

describe('Ring', () => {
  it('defaults to 30 seconds of 16 kHz s16le mono', () => {
    expect(new Ring().capacity).toBe(960000)
    expect(BYTES_PER_SEC).toBe(32000)
  })

  it('returns pushed audio in order', () => {
    const ring = new Ring(10)
    ring.push(bytes(4, 1))
    ring.push(bytes(4, 2))
    expect([...ring.snapshot()]).toEqual([1, 1, 1, 1, 2, 2, 2, 2])
  })

  it('keeps only the newest capacity bytes, cutting inside a chunk', () => {
    const ring = new Ring(10)
    ring.push(bytes(4, 1))
    ring.push(bytes(4, 2))
    ring.push(bytes(4, 3))
    expect([...ring.snapshot()]).toEqual([1, 1, 2, 2, 2, 2, 3, 3, 3, 3])
    ring.push(bytes(20, 4))
    expect([...ring.snapshot()]).toEqual(Array(10).fill(4))
  })

  it('holds exactly 30 s after a minute of 100 ms frames', () => {
    const ring = new Ring()
    for (let i = 0; i < 600; i++) ring.push(bytes(3200, i % 251))
    expect(ring.seconds).toBe(30)
    const snap = ring.snapshot()
    expect(snap.length).toBe(960000)
    expect(snap[0]).toBe(300 % 251)
    expect(snap[snap.length - 1]).toBe(599 % 251)
  })

  it('copies chunks so a reused source buffer cannot corrupt it', () => {
    const ring = new Ring(10)
    const chunk = bytes(4, 1)
    ring.push(chunk)
    chunk.fill(9)
    expect([...ring.snapshot()]).toEqual([1, 1, 1, 1])
  })

  it('since(mark) returns only audio pushed after the mark', () => {
    const ring = new Ring(10)
    ring.push(bytes(4, 1))
    const mark = ring.mark()
    expect(ring.since(mark).length).toBe(0)
    ring.push(bytes(2, 2))
    ring.push(bytes(2, 3))
    expect([...ring.since(mark)]).toEqual([2, 2, 3, 3])
    ring.push(bytes(20, 4))
    expect(ring.since(mark).length).toBe(10) // bounded by what is still buffered
  })

  it('mark survives clear()', () => {
    const ring = new Ring(10)
    ring.push(bytes(4, 1))
    ring.clear()
    const mark = ring.mark()
    ring.push(bytes(2, 2))
    expect([...ring.since(mark)]).toEqual([2, 2])
  })

  it('clear() empties the buffer and restore() puts audio back in front', () => {
    const ring = new Ring(10)
    ring.push(bytes(6, 1))
    const snap = ring.snapshot()
    ring.clear()
    expect(ring.seconds).toBe(0)
    expect(ring.snapshot().length).toBe(0)
    ring.push(bytes(6, 2))
    ring.restore(snap)
    expect([...ring.snapshot()]).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 2, 2])
  })

  it('reports the peak level since the last read', () => {
    const ring = new Ring()
    expect(ring.takeLevel()).toBe(0)
    ring.push(tone(0.5))
    ring.push(tone(0.01))
    const level = ring.takeLevel()
    expect(level).toBeGreaterThan(0.3)
    expect(level).toBeLessThan(0.4)
    expect(ring.takeLevel()).toBe(0)
  })
})

describe('level helpers', () => {
  it('rms handles silence, empty and odd-length input', () => {
    expect(rms(new Uint8Array(0))).toBe(0)
    expect(rms(new Uint8Array(3200))).toBe(0)
    expect(rms(new Uint8Array(3))).toBe(0)
  })

  it('meterStep maps silence to 0 and loud speech to 7, monotonically', () => {
    expect(meterStep(0)).toBe(0)
    expect(meterStep(1)).toBe(7)
    const steps = [0.0005, 0.002, 0.01, 0.05, 0.25].map(meterStep)
    expect([...steps].sort((a, b) => a - b)).toEqual(steps)
    expect(new Set(steps).size).toBeGreaterThan(3)
  })
})
