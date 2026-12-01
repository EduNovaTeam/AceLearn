// @vitest-environment node
import { describe, expect, it, vi, type Mock } from 'vitest';
import { captureRegion, MAX_CAPTURE_SIDE, type CaptureTarget } from '@/main/capture';

const MB = 1024 * 1024;

interface FakeImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize: Mock<(size: { width: number; height: number }) => FakeImage>;
  toPNG(): Buffer;
  toJPEG: Mock<(quality: number) => Buffer>;
}
interface FakeTarget { capturePage: Mock<() => Promise<FakeImage>>; getZoomFactor(): number }

/** NativeImage stand-in: its size, and how large its PNG / JPEG encodings come out. */
function fakeImage(width: number, height: number, bytes: { png?: number; jpeg?: number; empty?: boolean } = {}): FakeImage {
  return {
    isEmpty: () => bytes.empty ?? false,
    getSize: () => ({ width, height }),
    resize: vi.fn((size: { width: number; height: number }) => fakeImage(size.width, size.height, bytes)),
    toPNG: () => Buffer.alloc(bytes.png ?? 100, 1),
    toJPEG: vi.fn(() => Buffer.alloc(bytes.jpeg ?? 50, 2)),
  };
}

function target(image: FakeImage, zoomFactor = 1): FakeTarget {
  return { capturePage: vi.fn(async () => image), getZoomFactor: () => zoomFactor };
}

const capture = (contents: FakeTarget, rect: unknown) => captureRegion(contents as unknown as CaptureTarget, rect);

describe('window region capture', () => {
  it('captures the CSS-pixel selection at the page zoom, widening to whole device-independent pixels', async () => {
    const contents = target(fakeImage(300, 150), 1.5);
    const result = await capture(contents, { x: 10.5, y: 20.25, width: 100, height: 50 });
    // left 15.75 → 15, top 30.375 → 30, right 165.75 → 166, bottom 105.375 → 106
    expect(contents.capturePage).toHaveBeenCalledWith({ x: 15, y: 30, width: 151, height: 76 });
    expect(result.mediaType).toBe('image/png');
    expect(result.data).toHaveLength(100);
  });

  it('scales the long side down to the limit and leaves smaller captures as they are', async () => {
    const wide = fakeImage(3200, 1000);
    await capture(target(wide), { x: 0, y: 0, width: 1600, height: 500 });
    expect(wide.resize).toHaveBeenCalledWith({ width: MAX_CAPTURE_SIDE, height: 500, quality: 'best' });

    const small = fakeImage(800, 600);
    await capture(target(small), { x: 0, y: 0, width: 400, height: 300 });
    expect(small.resize).not.toHaveBeenCalled();
  });

  it('falls back to JPEG when the PNG is over 2 MB and fails when neither fits', async () => {
    const photo = fakeImage(1000, 800, { png: 2 * MB + 1, jpeg: MB });
    const result = await capture(target(photo), { x: 0, y: 0, width: 500, height: 400 });
    expect(result.mediaType).toBe('image/jpeg');
    expect(photo.toJPEG).toHaveBeenCalledWith(90);

    await expect(capture(target(fakeImage(1000, 800, { png: 3 * MB, jpeg: 3 * MB })), { x: 0, y: 0, width: 500, height: 400 }))
      .rejects.toThrow();
  });

  it('rejects invalid regions without capturing and reports an empty capture', async () => {
    const contents = target(fakeImage(100, 100));
    for (const rect of [
      null, {}, { x: '1', y: 0, width: 10, height: 10 }, { x: Number.NaN, y: 0, width: 10, height: 10 },
      { x: -1, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 200_000, height: 10 },
    ]) {
      await expect(capture(contents, rect)).rejects.toThrow('Invalid capture region.');
    }
    expect(contents.capturePage).not.toHaveBeenCalled();

    await expect(capture(target(fakeImage(0, 0, { empty: true })), { x: 0, y: 0, width: 10, height: 10 })).rejects.toThrow();
  });
});
