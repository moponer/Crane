import { describe, expect, it } from 'vitest';

import { RemoteServerApi, ServerApiError } from '../serverApi';

function fetchReturning(status: number, body: string): typeof fetch {
  return (async () =>
    new Response(body, {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch;
}

describe('RemoteServerApi auth error classification', () => {
  const api = (status: number, body: string): RemoteServerApi =>
    new RemoteServerApi('https://remote.example', fetchReturning(status, body));

  it('does not treat an empty 401 as proof the device authorization ended', async () => {
    await expect(api(401, '').refresh('00000000-0000-4000-8000-000000000000', 'refresh-token-value')).rejects.toMatchObject({
      code: 'REQUEST_REJECTED',
      retryable: true,
    });
  });

  it('does not treat an unstructured 403 as a terminal device error', async () => {
    await expect(
      api(403, '<html>proxy</html>').refresh('00000000-0000-4000-8000-000000000000', 'refresh-token-value')
    ).rejects.toMatchObject({ code: 'REQUEST_REJECTED' });
  });

  it('honours an explicit DEVICE_REVOKED error envelope', async () => {
    await expect(
      api(401, JSON.stringify({ error: { code: 'DEVICE_REVOKED', message: 'revoked', retryable: false } })).refresh(
        '00000000-0000-4000-8000-000000000000',
        'refresh-token-value'
      )
    ).rejects.toMatchObject({ code: 'DEVICE_REVOKED', retryable: false });
  });

  it('rejects a malformed token pair without inventing credentials', async () => {
    const error = await api(200, JSON.stringify({ accessToken: 'short' }))
      .refresh('00000000-0000-4000-8000-000000000000', 'refresh-token-value')
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ServerApiError);
  });

  it('sends the trusted Origin only on the Better Auth sign-in call', async () => {
    let captured: { url: string; origin: string | null; authorization: string | null } | undefined;
    const fetchImpl = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
      const headers = init?.headers ?? {};
      captured = {
        url: String(input),
        origin: headers.origin ?? headers.Origin ?? null,
        authorization: headers.authorization ?? headers.Authorization ?? null,
      };
      return new Response(
        JSON.stringify({ token: 'token-value-1234567890', user: { email: 'dev@example.com' } }),
        { status: 200 }
      );
    }) as typeof fetch;

    const api = new RemoteServerApi('https://remote.example', fetchImpl);
    const result = await api.signIn(
      'dev@example.com',
      'a-long-password',
      'https://hermix.cssso.com'
    );
    expect(result).toEqual({ token: 'token-value-1234567890', account: 'dev@example.com' });
    expect(captured?.url).toBe('https://remote.example/api/auth/sign-in/email');
    expect(captured?.origin).toBe('https://hermix.cssso.com');
    expect(captured?.authorization).toBeNull();
  });

  it('reads the Better Auth profile and optional wallet balance', async () => {
    const responses: Record<string, Response> = {
      '/api/auth/get-session': new Response(
        JSON.stringify({ user: { email: 'dev@example.com', name: 'Crane Dev' } }),
        { status: 200 }
      ),
      '/v1/wallet': new Response(JSON.stringify({ balance: 12.4 }), { status: 200 }),
    };
    const fetchImpl = (async (input: unknown) => {
      const url = new URL(String(input));
      return responses[url.pathname] ?? new Response('', { status: 404 });
    }) as typeof fetch;
    const api = new RemoteServerApi('https://remote.example', fetchImpl);
    await expect(api.session('account-token')).resolves.toEqual({
      email: 'dev@example.com',
      name: 'Crane Dev',
    });
    await expect(api.wallet('account-token')).resolves.toBe(12.4);
  });

  it('treats a missing wallet endpoint as no balance instead of an error', async () => {
    const fetchImpl = (async () => new Response('', { status: 404 })) as typeof fetch;
    const api = new RemoteServerApi('https://remote.example', fetchImpl);
    await expect(api.wallet('account-token')).resolves.toBeNull();
  });

  it('signs up with the trusted Origin before retrying sign-in', async () => {
    const calls: Array<{ url: string; body: unknown; origin: string | null }> = [];
    const fetchImpl = (async (input: unknown, init?: { body?: string; headers?: Record<string, string> }) => {
      const headers = init?.headers ?? {};
      calls.push({
        url: String(input),
        body: init?.body ? JSON.parse(init.body) : undefined,
        origin: headers.origin ?? headers.Origin ?? null,
      });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const api = new RemoteServerApi('https://remote.example', fetchImpl);
    await api.signUp('dev@example.com', 'a-long-password', 'Crane Dev', 'https://hermix.cssso.com');
    expect(calls[0].url).toBe('https://remote.example/api/auth/sign-up/email');
    expect(calls[0].body).toEqual({
      email: 'dev@example.com',
      password: 'a-long-password',
      name: 'Crane Dev',
    });
    expect(calls[0].origin).toBe('https://hermix.cssso.com');
  });
});
