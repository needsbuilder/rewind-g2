// 30-second ring buffer of microphone PCM (16 kHz, signed 16-bit LE, mono).
//
// Privacy model: this buffer is the ONLY place audio lives. It is held in
// WebView memory, never written to storage, and leaves the device only when
// the user taps (see machine.ts). Older audio is overwritten continuously.

export const BYTES_PER_SEC = 16000 * 2
export const RING_SECONDS = 30

/** RMS of an s16le chunk, normalised to 0..1. */
export function rms(pcm: Uint8Array): number {
  const n = pcm.length >> 1
  if (n === 0) return 0
  const view = new DataView(pcm.buffer, pcm.byteOffset, n * 2)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const s = view.getInt16(i * 2, true) / 32768
    sum += s * s
  }
  return Math.sqrt(sum / n)
}

/** Maps RMS to 0..7 on a dB scale (-60 dB silence .. -12 dB loud speech). */
export function meterStep(level: number): number {
  if (level <= 0) return 0
  const db = 20 * Math.log10(level)
  return Math.max(0, Math.min(7, Math.round(((db + 60) / 48) * 7)))
}

export class Ring {
  private chunks: Uint8Array[] = []
  private bytes = 0
  private total = 0
  private peak = 0

  constructor(readonly capacity = RING_SECONDS * BYTES_PER_SEC) {}

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return
    this.chunks.push(chunk.slice()) // copy: the bridge may reuse its buffer
    this.bytes += chunk.length
    this.total += chunk.length
    this.peak = Math.max(this.peak, rms(chunk))
    this.trim()
  }

  /** Puts audio back at the front, e.g. after a failed upload. */
  restore(pcm: Uint8Array): void {
    if (pcm.length === 0) return
    this.chunks.unshift(pcm)
    this.bytes += pcm.length
    this.trim()
  }

  /** The buffered audio, oldest first. */
  snapshot(): Uint8Array {
    return this.tail(this.bytes)
  }

  /** A position to pass to since(); counts every byte ever pushed. */
  mark(): number {
    return this.total
  }

  /** Audio pushed after mark() was taken (what is still buffered of it). */
  since(mark: number): Uint8Array {
    return this.tail(Math.max(0, Math.min(this.total - mark, this.bytes)))
  }

  clear(): void {
    this.chunks = []
    this.bytes = 0
  }

  get seconds(): number {
    return this.bytes / BYTES_PER_SEC
  }

  /** Loudest chunk RMS (0..1) since the previous call. */
  takeLevel(): number {
    const p = this.peak
    this.peak = 0
    return p
  }

  private tail(length: number): Uint8Array {
    const out = new Uint8Array(length)
    let end = length
    for (let i = this.chunks.length - 1; i >= 0 && end > 0; i--) {
      const c = this.chunks[i]
      const part = c.length <= end ? c : c.subarray(c.length - end)
      end -= part.length
      out.set(part, end)
    }
    return out
  }

  private trim(): void {
    while (this.bytes > this.capacity) {
      const over = this.bytes - this.capacity
      const head = this.chunks[0]
      if (head.length <= over) {
        this.chunks.shift()
        this.bytes -= head.length
      } else {
        this.chunks[0] = head.subarray(over)
        this.bytes -= over
      }
    }
  }
}
