import { afterEach, describe, expect, test, vi } from 'vitest';
import { ScreenShareError, isLive, requestScreenShare } from '../src/proctoring/screen';

const fakeStream = (surface?: string, readyState = 'live') => {
  const track = { readyState, stop: vi.fn(), getSettings: () => (surface ? { displaySurface: surface } : {}) };
  return { track, stream: { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream };
};
const withDisplayMedia = (impl: (opts: DisplayMediaStreamOptions) => Promise<MediaStream>) => {
  const getDisplayMedia = vi.fn(impl);
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
  return getDisplayMedia;
};
afterEach(() => vi.unstubAllGlobals());

describe('F-02 required screen sharing', () => {
  test('asks the browser for the entire screen, without audio and without surface switching', async () => {
    const { stream } = fakeStream('monitor');
    const gdm = withDisplayMedia(async () => stream);
    await expect(requestScreenShare()).resolves.toBe(stream);
    const opts = gdm.mock.calls[0][0] as Record<string, unknown>;
    expect(opts.audio).toBe(false);
    expect((opts.video as Record<string, unknown>).displaySurface).toBe('monitor');
    expect(opts.monitorTypeSurfaces).toBe('include');
    expect(opts.surfaceSwitching).toBe('exclude');
  });

  for (const surface of ['window', 'browser']) {
    test(`refuses a shared ${surface} and stops it`, async () => {
      const { stream, track } = fakeStream(surface);
      withDisplayMedia(async () => stream);
      const err = await requestScreenShare().catch((e) => e);
      expect(err).toBeInstanceOf(ScreenShareError);
      expect(err.reason).toBe('not-entire-screen');
      expect(track.stop).toHaveBeenCalled();
    });
  }

  test('a cancelled picker gives clear instructions', async () => {
    withDisplayMedia(async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); });
    const err = await requestScreenShare().catch((e) => e);
    expect(err.reason).toBe('cancelled');
    expect(err.message).toMatch(/entire screen/);
  });

  test('browsers without screen sharing are reported', async () => {
    vi.stubGlobal('navigator', { mediaDevices: {} });
    expect((await requestScreenShare().catch((e) => e)).reason).toBe('unsupported');
  });

  test('isLive follows the track state', () => {
    expect(isLive(fakeStream('monitor').stream)).toBe(true);
    expect(isLive(fakeStream('monitor', 'ended').stream)).toBe(false);
    expect(isLive(null)).toBe(false);
  });
});
