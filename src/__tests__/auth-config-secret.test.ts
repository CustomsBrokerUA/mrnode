// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it('does not supply a predictable signing secret when one is missing', async () => {
  vi.stubEnv('AUTH_SECRET', undefined);
  vi.stubEnv('NEXTAUTH_SECRET', undefined);
  vi.resetModules();
  const { authConfig } = await import('../auth.config');
  expect(authConfig.secret).toBeUndefined();
});

it('preserves the explicitly configured signing secret', async () => {
  vi.stubEnv('AUTH_SECRET', 'synthetic-signing-secret-for-test-only');
  vi.resetModules();
  const { authConfig } = await import('../auth.config');
  expect(authConfig.secret).toBe('synthetic-signing-secret-for-test-only');
});

it('real Auth.js session endpoint fails closed without its signing secret', async () => {
  vi.stubEnv('AUTH_SECRET', undefined);
  vi.stubEnv('NEXTAUTH_SECRET', undefined);
  for (let i = 1; i <= 3; i++) vi.stubEnv(`AUTH_SECRET_${i}`, undefined);
  vi.resetModules();
  const { authConfig } = await import('../auth.config');
  const { Auth } = await import('@auth/core');
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const response = await Auth(new Request('http://localhost/api/auth/session'), {
      secret: authConfig.secret, providers: authConfig.providers, pages: authConfig.pages,
      trustHost: true, basePath: '/api/auth',
    });
    expect(response.status).toBe(500);
    expect(String(report.mock.calls.flat().join(' '))).toContain('MissingSecret');
  } finally {
    report.mockRestore();
  }
});

it('real Auth.js session endpoint accepts an explicitly configured secret', async () => {
  vi.stubEnv('AUTH_SECRET', 'synthetic-configured-signing-secret-for-test-only');
  vi.resetModules();
  const { authConfig } = await import('../auth.config');
  const { Auth } = await import('@auth/core');
  const response = await Auth(new Request('http://localhost/api/auth/session'), {
    secret: authConfig.secret, providers: authConfig.providers, pages: authConfig.pages,
    trustHost: true, basePath: '/api/auth',
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toBeNull();
});
