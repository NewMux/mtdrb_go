/**
 * The token store in a browser. The refresh token itself is an httpOnly
 * cookie; what a reload must find again is that there is one.
 */

jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));
jest.mock('expo-secure-store', () => ({}));

import { ApiClient, COOKIE_REFRESH, type TokenStore } from '@/api/client';
import { stubFetch } from './support';

const stored = new Map<string, string>();
beforeAll(() => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => { stored.set(k, v); },
    removeItem: (k: string) => { stored.delete(k); },
  } });
});

/** A page load: module state is gone, localStorage is not. */
function load(): TokenStore {
  let tokens: TokenStore | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    tokens = (require('@/auth/tokens') as { secureTokens: TokenStore }).secureTokens;
  });
  return tokens!;
}

it('is still signed in after a reload, and refreshes from the cookie', async () => {
  await load().save('access-1', COOKIE_REFRESH);
  expect(JSON.stringify([...stored])).not.toContain('access-1');

  const tokens = load();
  expect(await tokens.accessToken()).toBeNull();
  expect(await tokens.refreshToken()).toBe(COOKIE_REFRESH);

  let first = true;
  const { fetch, calls } = stubFetch((url) => {
    if (url.endsWith('/v1/auth/refresh')) {
      return { status: 200, body: { account: {}, tokens: { access_token: 'access-2', refresh_token: '' } } };
    }
    if (first) { first = false; return { status: 401, body: { error: { code: 'unauthorized', message: 'no token' } } }; }
    return { status: 200, body: { ok: true } };
  });
  const api = new ApiClient({ baseUrl: 'https://api.test', tokens, fetchImpl: fetch, cookieTransport: true });
  await expect(api.get('/v1/session/profile')).resolves.toEqual({ ok: true });
  expect(calls.find((c) => c.url.endsWith('/refresh'))?.init?.credentials).toBe('include');
  expect(await tokens.accessToken()).toBe('access-2');
});

it('is signed out after a reload once it has signed out', async () => {
  const tokens = load();
  await tokens.save('access-1', COOKIE_REFRESH);
  await tokens.clear();
  expect(await load().refreshToken()).toBeNull();
});
