import { describe, expect, it } from 'vitest';

import {
  parseWalletBalance,
  parseWalletCurrency,
  registerAccount,
  signInOrSignUp,
  type AccountAuthApi,
} from '../accountAuth';
import { ServerApiError } from '../serverApi';

function stubApi(overrides: Partial<AccountAuthApi> = {}): AccountAuthApi {
  return {
    signIn: async () => ({ token: 'token-value-1234567890', account: 'dev@example.com' }),
    signUp: async () => undefined,
    ...overrides,
  } as AccountAuthApi;
}

describe('account login is also registration', () => {
  it('signs in directly when the account exists', async () => {
    const calls: string[] = [];
    const api = stubApi({
      signIn: async () => {
        calls.push('signIn');
        return { token: 'token-value-1234567890', account: 'dev@example.com' };
      },
      signUp: async () => {
        calls.push('signUp');
      },
    });
    await expect(
      signInOrSignUp(api, 'dev@example.com', 'password123', 'https://hermix.cssso.com')
    ).resolves.toMatchObject({ token: 'token-value-1234567890' });
    expect(calls).toEqual(['signIn']);
  });

  it('creates the account and retries sign-in when it does not exist', async () => {
    const calls: string[] = [];
    let attempts = 0;
    const api = stubApi({
      signIn: async () => {
        calls.push('signIn');
        attempts += 1;
        if (attempts === 1) throw new ServerApiError('AUTH_INVALID', 'no user', 401, false);
        return { token: 'token-value-1234567890', account: 'new@example.com' };
      },
      signUp: async (_email, _password, name) => {
        calls.push(`signUp:${name}`);
      },
    });
    await expect(
      signInOrSignUp(api, 'new@example.com', 'password123', 'https://hermix.cssso.com')
    ).resolves.toMatchObject({ token: 'token-value-1234567890' });
    expect(calls).toEqual(['signIn', 'signUp:new', 'signIn']);
  });

  it('does not attempt sign-up for transient failures', async () => {
    const calls: string[] = [];
    const api = stubApi({
      signIn: async () => {
        calls.push('signIn');
        throw new ServerApiError('CONNECTION_FAILED', 'network', 503, true);
      },
      signUp: async () => {
        calls.push('signUp');
      },
    });
    await expect(
      signInOrSignUp(api, 'dev@example.com', 'password123', 'https://hermix.cssso.com')
    ).rejects.toMatchObject({ code: 'CONNECTION_FAILED' });
    expect(calls).toEqual(['signIn']);
  });
});

describe('explicit registration', () => {
  it('creates the account and signs in', async () => {
    const calls: string[] = [];
    const api = stubApi({
      signUp: async () => {
        calls.push('signUp');
      },
      signIn: async () => {
        calls.push('signIn');
        return { token: 'token-value-1234567890', account: 'new@example.com' };
      },
    });

    await expect(
      registerAccount(api, 'new@example.com', 'password123', 'https://hermix.cssso.com')
    ).resolves.toMatchObject({ token: 'token-value-1234567890' });
    expect(calls).toEqual(['signUp', 'signIn']);
  });

  it('falls back to sign-in when the email is already registered', async () => {
    const calls: string[] = [];
    const api = stubApi({
      signUp: async () => {
        calls.push('signUp');
        throw new ServerApiError('INVALID_MESSAGE', 'User already exists. Use another email.', 422, false);
      },
      signIn: async () => {
        calls.push('signIn');
        return { token: 'token-value-1234567890', account: 'dev@example.com' };
      },
    });

    await expect(
      registerAccount(api, 'dev@example.com', 'password123', 'https://hermix.cssso.com')
    ).resolves.toMatchObject({ token: 'token-value-1234567890' });
    expect(calls).toEqual(['signUp', 'signIn']);
  });
});

describe('wallet parsing', () => {
  it('reads availableMicros as yuan', () => {
    expect(parseWalletBalance({ wallet: { availableMicros: 999386 } })).toBe(0.999386);
  });

  it('falls back to balanceMicros and ignores malformed values', () => {
    expect(parseWalletBalance({ wallet: { balanceMicros: 12_400_000 } })).toBe(12.4);
    expect(parseWalletBalance({ wallet: { availableMicros: 'x' } })).toBeNull();
    expect(parseWalletBalance({})).toBeNull();
    expect(parseWalletBalance(null)).toBeNull();
  });

  it('reads the wallet currency and defaults to CNY', () => {
    expect(parseWalletCurrency({ wallet: { currency: 'CNY' } })).toBe('CNY');
    expect(parseWalletCurrency({ wallet: { currency: 'usd' } })).toBe('CNY');
    expect(parseWalletCurrency({ wallet: {} })).toBe('CNY');
    expect(parseWalletCurrency(null)).toBe('CNY');
  });
});
