import { ServerApiError, type RemoteServerApi } from './serverApi';

export interface AccountSignInResult {
  token: string;
  account?: string;
  name?: string;
}

export type AccountAuthApi = Pick<RemoteServerApi, 'signIn' | 'signUp'>;

/** Explicit registration: create the account, then sign in. */
export async function registerAccount(
  api: AccountAuthApi,
  email: string,
  password: string,
  trustedOrigin: string
): Promise<AccountSignInResult> {
  const normalized = email.trim();
  await api.signUp(
    normalized,
    password,
    normalized.split('@')[0] || 'Crane',
    trustedOrigin
  );
  return api.signIn(normalized, password, trustedOrigin);
}

/**
 * Login is also registration: try sign-in, and only when the account does not
 * exist (401/404 from Better Auth) create it and sign in again.
 */
export async function signInOrSignUp(
  api: AccountAuthApi,
  email: string,
  password: string,
  trustedOrigin: string
): Promise<AccountSignInResult> {
  const normalized = email.trim();
  try {
    return await api.signIn(normalized, password, trustedOrigin);
  } catch (error) {
    if (
      error instanceof ServerApiError &&
      (error.status === 401 || error.status === 404)
    ) {
      await api.signUp(
        normalized,
        password,
        normalized.split('@')[0] || 'Crane',
        trustedOrigin
      );
      return api.signIn(normalized, password, trustedOrigin);
    }
    throw error;
  }
}

/** Reads the CNY wallet balance (yuan) from `/v1/config/models`. */
export function parseWalletBalance(models: unknown): number | null {
  if (typeof models !== 'object' || models === null) return null;
  const wallet = (models as { wallet?: unknown }).wallet;
  if (typeof wallet !== 'object' || wallet === null) return null;
  const record = wallet as Record<string, unknown>;
  const micros =
    typeof record.availableMicros === 'number'
      ? record.availableMicros
      : typeof record.balanceMicros === 'number'
        ? record.balanceMicros
        : undefined;
  if (micros === undefined || !Number.isFinite(micros)) return null;
  return micros / 1_000_000;
}

/** Wallet currency reported by the cloud, defaulting to CNY. */
export function parseWalletCurrency(models: unknown): string {
  if (typeof models !== 'object' || models === null) return 'CNY';
  const wallet = (models as { wallet?: unknown }).wallet;
  if (typeof wallet !== 'object' || wallet === null) return 'CNY';
  const currency = (wallet as { currency?: unknown }).currency;
  return typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : 'CNY';
}
