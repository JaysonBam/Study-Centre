import {
  corsHeaders,
  handleOptions,
  jsonResponse,
  verifyActiveUser
} from '../_shared/security.ts';
import {
  consumeOperationLimit,
  getAccessToken,
  recordSecurityEvent
} from '../_shared/gmail.ts';
import {
  classifyGmailProxyRequest,
  parseGmailThreadBatchRequest
} from '../_shared/gmailProxyPolicy.ts';

const GMAIL_BATCH_CONCURRENCY = 10;

const readSafeGoogleError = async (response: Response) => {
  const payload = await response.json().catch(() => ({})) as {
    error?: { status?: string; message?: string };
  };
  return {
    status: payload.error?.status || 'GOOGLE_API_ERROR',
    message: response.status === 403
      ? 'Gmail did not grant the required permission.'
      : response.status === 404
        ? 'The requested Gmail resource was not found.'
        : 'The Gmail request could not be completed.'
  };
};

Deno.serve(async (request) => {
  const options = handleOptions(request);
  if (options) return options;

  const user = await verifyActiveUser(request);
  if (!user) return jsonResponse(request, { error: 'unauthorized' }, 401);

  const url = new URL(request.url);
  const path = url.searchParams.get('path') || '';
  const allowed = classifyGmailProxyRequest(path, request.method);
  if (!allowed) {
    await recordSecurityEvent(user.id, 'gmail_proxy_request_rejected');
    return jsonResponse(request, { error: 'gmail_operation_not_allowed' }, 400);
  }

  try {
    if (!await consumeOperationLimit(user, allowed.operation, allowed.limit)) {
      return jsonResponse(request, { error: 'rate_limited' }, 429);
    }

    if (allowed.batch) {
      const body = await request.text();
      if (body.length > 35_000) return jsonResponse(request, { error: 'request_too_large' }, 413);
      const threadIds = parseGmailThreadBatchRequest(body);
      if (!threadIds) {
        await recordSecurityEvent(user.id, 'gmail_proxy_request_rejected');
        return jsonResponse(request, { error: 'gmail_operation_not_allowed' }, 400);
      }

      let currentToken = await getAccessToken(user.id);
      let tokenRefreshPromise: Promise<string> | null = null;
      const getRenewedToken = () => {
        if (!tokenRefreshPromise) {
          tokenRefreshPromise = getAccessToken(user.id, true).then((nextToken) => {
            currentToken = nextToken;
            return nextToken;
          });
        }
        return tokenRefreshPromise;
      };

      const threads = new Array<unknown>(threadIds.length);
      let nextIndex = 0;
      let failedResponse: Response | null = null;
      let rateLimited = false;

      await Promise.all(
        Array.from({ length: Math.min(GMAIL_BATCH_CONCURRENCY, threadIds.length) }, async () => {
          while (!failedResponse && !rateLimited && nextIndex < threadIds.length) {
            const index = nextIndex++;
            // The request-level allowance already paid for the first distinct thread.
            if (index > 0 && !await consumeOperationLimit(user, allowed.operation, allowed.limit)) {
              rateLimited = true;
              return;
            }
            if (rateLimited || failedResponse) return;
            const threadId = threadIds[index];
            const threadUrl = `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=full`;
            const tokenUsed = currentToken;
            let googleResponse = await fetch(threadUrl, {
              method: 'GET',
              headers: { Authorization: `Bearer ${tokenUsed}` }
            });
            if (googleResponse.status === 401) {
              const renewed = currentToken !== tokenUsed ? currentToken : await getRenewedToken();
              googleResponse = await fetch(threadUrl, {
                method: 'GET',
                headers: { Authorization: `Bearer ${renewed}` }
              });
            }
            if (!googleResponse.ok) {
              if (!failedResponse) failedResponse = googleResponse;
              return;
            }
            threads[index] = await googleResponse.json();
          }
        })
      );

      if (rateLimited) return jsonResponse(request, { error: 'rate_limited' }, 429);
      if (failedResponse) {
        const failed: Response = failedResponse;
        const safeError = await readSafeGoogleError(failed);
        await recordSecurityEvent(user.id, 'gmail_operation_failed', {
          operation: allowed.operation,
          google_status: failed.status
        });
        return jsonResponse(
          request,
          { error: safeError.status, error_description: safeError.message },
          failed.status
        );
      }

      return jsonResponse(request, { threads }, 200);
    }

    const accessToken = await getAccessToken(user.id);
    const body = request.method === 'POST' ? await request.text() : undefined;
    if (body && body.length > 35_000_000) {
      return jsonResponse(request, { error: 'request_too_large' }, 413);
    }

    let googleResponse = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${allowed.path}`, {
      method: allowed.method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(request.method === 'POST' ? { 'Content-Type': 'application/json' } : {})
      },
      body
    });

    if (googleResponse.status === 401) {
      const renewedAccessToken = await getAccessToken(user.id, true);
      googleResponse = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${allowed.path}`, {
        method: allowed.method,
        headers: {
          Authorization: `Bearer ${renewedAccessToken}`,
          ...(request.method === 'POST' ? { 'Content-Type': 'application/json' } : {})
        },
        body
      });
    }

    if (!googleResponse.ok) {
      const safeError = await readSafeGoogleError(googleResponse);
      await recordSecurityEvent(user.id, 'gmail_operation_failed', {
        operation: allowed.operation,
        google_status: googleResponse.status
      });
      return jsonResponse(request, { error: safeError.status, error_description: safeError.message }, googleResponse.status);
    }

    const responseBody = await googleResponse.arrayBuffer();
    return new Response(responseBody, {
      status: googleResponse.status,
      headers: {
        ...corsHeaders(request),
        'Cache-Control': 'no-store',
        'Content-Type': googleResponse.headers.get('Content-Type') || 'application/json',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'gmail_operation_failed';
    console.error('gmail-proxy failed', code);
    await recordSecurityEvent(user.id, 'gmail_operation_failed', {
      operation: allowed.operation
    });
    if (code === 'gmail_connection_required' || code === 'gmail_reconnect_required') {
      return jsonResponse(request, { error: code }, 401);
    }
    return jsonResponse(request, {
      error: 'gmail_operation_failed',
      error_description: 'The Gmail request could not be completed.'
    }, 502);
  }
});
