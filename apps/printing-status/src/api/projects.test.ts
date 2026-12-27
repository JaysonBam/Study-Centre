import assert from 'node:assert/strict';
import test from 'node:test';
import { invokePublicRpc } from './_internal/supabase.ts';

test('invokePublicRpc sends anonymous PostgREST headers and parses JSON payload', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  globalThis.fetch = (async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(JSON.stringify([{ project_code: 'ABCDE' }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const result = await invokePublicRpc<Array<{ project_code: string }>>(
      'get_public_project_status',
      { project_code: 'ABCDE' },
      { url: 'https://fixture.invalid/', anonKey: 'fixture-key' },
    );
    assert.equal(result.error, null);
    assert.deepEqual(result.data, [{ project_code: 'ABCDE' }]);
    assert.equal(capturedUrl, 'https://fixture.invalid/rest/v1/rpc/get_public_project_status');
    assert.equal(capturedInit?.method, 'POST');
    assert.equal(capturedInit?.body, JSON.stringify({ project_code: 'ABCDE' }));
    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers.apikey, 'fixture-key');
    assert.equal(headers.Authorization, 'Bearer fixture-key');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('invokePublicRpc surfaces non-2xx messages and network failures as error results', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: 'Service temporarily unavailable' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  try {
    const httpError = await invokePublicRpc(
      'get_public_project_status',
      { project_code: 'ABCDE' },
      { url: 'https://fixture.invalid', anonKey: 'fixture-key' },
    );
    assert.equal(httpError.data, null);
    assert.match(httpError.error?.message ?? '', /Service temporarily unavailable/);

    globalThis.fetch = (async () => {
      throw new TypeError('Network unreachable');
    }) as typeof fetch;
    const networkError = await invokePublicRpc(
      'get_public_project_status',
      { project_code: 'ABCDE' },
      { url: 'https://fixture.invalid', anonKey: 'fixture-key' },
    );
    assert.equal(networkError.data, null);
    assert.match(networkError.error?.message ?? '', /Network unreachable/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
