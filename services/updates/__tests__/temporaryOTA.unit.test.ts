import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Updates from 'expo-updates';
import { Platform } from 'react-native';
import { getPendingTemporaryOTAUpdate, prepareTemporaryOTAUpdate } from '../temporaryOTA';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  },
}));

jest.mock('expo-updates', () => ({
  isEnabled: true,
  channel: null,
  runtimeVersion: '1.0.2',
  updateId: '123e4567-e89b-12d3-a456-426614174000',
  setUpdateURLAndRequestHeadersOverride: jest.fn(),
}));

describe('prepareTemporaryOTAUpdate', () => {
  const now = Date.parse('2026-10-01T12:00:00.000Z');
  const storage = new Map<string, string>();
  const pendingPointer = {
    active: true, updateUrl: 'https://pending-ci.trycloudflare.com/api/manifest',
    runtimeVersion: '1.0.2', updateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', runId: 150,
    expiresAt: '2026-10-01T12:10:00.000Z',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    storage.clear();
    jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => storage.get(key) ?? null);
    jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => { storage.set(key, value); });
    jest.mocked(AsyncStorage.removeItem).mockImplementation(async (key) => { storage.delete(key); });
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  });

  it('configures a live CI tunnel and marks the app restart as required', async () => {
    const updateUrl = 'https://openfy-ci.trycloudflare.com/api/manifest';
    const fetcher = jest.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        active: true,
        updateUrl,
        runtimeVersion: '1.0.2',
        runId: 123,
        expiresAt: '2026-10-01T12:10:05.000Z',
      }),
    });

    await expect(
      prepareTemporaryOTAUpdate('manual', {
        fetcher,
        now: () => now,
        pointerUrl: 'https://github.com/ompo-dev/openfy/ota-pointer.json',
      })
    ).resolves.toEqual({
      status: 'restart-required',
      runId: 123,
      expiresAt: '2026-10-01T12:10:05.000Z',
    });
    expect(Updates.setUpdateURLAndRequestHeadersOverride).toHaveBeenCalledWith({
      updateUrl,
      requestHeaders: {},
    });
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(
      'openfy_temporary_ota_url_v1',
      updateUrl
    );
    expect(JSON.parse(storage.get('openfy_pending_temporary_ota_v1')!)).toMatchObject({ runId: 123, updateUrl });
  });

  it('rejects a tunnel for a different runtime and does not change native settings', async () => {
    const fetcher = jest.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        active: true,
        updateUrl: 'https://openfy-ci.trycloudflare.com/api/manifest',
        runtimeVersion: '9.9.9',
        runId: 124,
        expiresAt: '2026-10-01T12:10:05.000Z',
      }),
    });

    await expect(
      prepareTemporaryOTAUpdate('manual', { fetcher, now: () => now })
    ).resolves.toEqual({
      status: 'incompatible',
      reason: 'runtime-version-mismatch',
    });
    expect(Updates.setUpdateURLAndRequestHeadersOverride).not.toHaveBeenCalled();
  });

  it.each([
    { updateUrl: 'https://pending-ci.trycloudflare.com:8443/api/manifest' },
    { updateUrl: 'https://pending-ci.trycloudflare.com.evil.example/api/manifest' },
    { updateUrl: 'https://user:pass@pending-ci.trycloudflare.com/api/manifest' },
    { runId: -1 },
  ])('rejects malformed or unauthorized pointer fields: %o', async (fields) => {
    const fetcher = jest.fn().mockResolvedValue({
      status: 200, ok: true, json: async () => ({ ...pendingPointer, ...fields }),
    });
    await expect(prepareTemporaryOTAUpdate('manual', { fetcher, now: () => now })).resolves.toEqual({ status: 'inactive' });
    expect(Updates.setUpdateURLAndRequestHeadersOverride).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('treats the already-running bundle as up to date without reconfiguring OTA', async () => {
    const updateUrl = 'https://openfy-ci.trycloudflare.com/api/manifest';
    const fetcher = jest.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        active: true,
        updateUrl,
        runtimeVersion: '1.0.2',
        updateId: '123e4567-e89b-12d3-a456-426614174000',
        createdAt: '2026-10-01T12:00:00.000Z',
        runId: 123,
        expiresAt: '2026-10-01T12:10:05.000Z',
      }),
    });

    await expect(
      prepareTemporaryOTAUpdate('manual', { fetcher, now: () => now })
    ).resolves.toEqual({
      status: 'already-installed',
      runId: 123,
      expiresAt: '2026-10-01T12:10:05.000Z',
    });
    expect(Updates.setUpdateURLAndRequestHeadersOverride).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  it('does not contact the CI endpoint when there is no locally saved update', async () => {
    const fetcher = jest.fn();
    await expect(prepareTemporaryOTAUpdate('automatic', {
      pendingOnly: true, fetcher, now: () => now,
    })).resolves.toEqual({ status: 'inactive' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reuses the saved CI notice across launches without re-fetching the pointer', async () => {
    storage.set('openfy_pending_temporary_ota_v1', JSON.stringify(pendingPointer));
    storage.set('openfy_temporary_ota_url_v1', pendingPointer.updateUrl);
    const fetcher = jest.fn();
    await expect(prepareTemporaryOTAUpdate('automatic', {
      pendingOnly: true, fetcher, now: () => now,
    })).resolves.toMatchObject({ status: 'ready', runId: 150 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await getPendingTemporaryOTAUpdate()).toEqual(pendingPointer);
  });

  it('clears the notice after the expected bundle is running and performs no further network check', async () => {
    storage.set('openfy_pending_temporary_ota_v1', JSON.stringify({
      ...pendingPointer, updateId: Updates.updateId,
    }));
    expect(await getPendingTemporaryOTAUpdate()).toBeNull();
    expect(storage.has('openfy_pending_temporary_ota_v1')).toBe(false);
    const fetcher = jest.fn();
    await prepareTemporaryOTAUpdate('automatic', { pendingOnly: true, fetcher, now: () => now });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('ignores a corrupt local notice without blocking startup', async () => {
    storage.set('openfy_pending_temporary_ota_v1', '{broken');
    expect(await getPendingTemporaryOTAUpdate()).toBeNull();
    expect(storage.has('openfy_pending_temporary_ota_v1')).toBe(false);
  });

  it('ignores expired and non-HTTPS pointers', async () => {
    const fetcher = jest.fn()
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        json: async () => ({
          active: true,
          updateUrl: 'https://expired.trycloudflare.com/api/manifest',
          runtimeVersion: '1.0.2',
          runId: 125,
          expiresAt: '2026-10-01T11:59:59.000Z',
        }),
      })
      .mockResolvedValueOnce({
      status: 200,
      ok: true,
      json: async () => ({
        active: true,
        updateUrl: 'http://openfy-ci.trycloudflare.com/api/manifest',
        runtimeVersion: '1.0.2',
        runId: 125,
        expiresAt: '2026-10-01T12:10:05.000Z',
      }),
      });

    await expect(
      prepareTemporaryOTAUpdate('manual', { fetcher, now: () => now })
    ).resolves.toEqual({ status: 'inactive' });
    await expect(
      prepareTemporaryOTAUpdate('manual', { fetcher, now: () => now })
    ).resolves.toEqual({ status: 'inactive' });
    expect(Updates.setUpdateURLAndRequestHeadersOverride).not.toHaveBeenCalled();
  });

  it('aborts a stalled pointer request instead of holding startup indefinitely', async () => {
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn((_url, options) => new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
      const pending = prepareTemporaryOTAUpdate('automatic', { fetcher, now: () => now });
      const assertion = expect(pending).rejects.toThrow('aborted');
      await jest.advanceTimersByTimeAsync(8_000);
      await assertion;
      expect(Updates.setUpdateURLAndRequestHeadersOverride).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
