export type AllowedGmailRequest = {
  batch?: boolean;
  method: 'GET' | 'POST';
  operation: 'gmail_read' | 'gmail_write' | 'gmail_attachment';
  limit: number;
  path: string;
};

const idPattern = /^[A-Za-z0-9_-]{1,1024}$/;
const pageTokenPattern = /^[-A-Za-z0-9_+/=]{1,1024}$/;

const hasOnlyParams = (url: URL, allowed: string[]) =>
  [...url.searchParams.keys()].every((key) => allowed.includes(key));

const hasUnsafePathSyntax = (rawPath: string) => {
  const pathOnly = rawPath.split('?', 1)[0];
  if (rawPath.includes('\\') || /[\u0000-\u001f\u007f]/.test(rawPath)) return true;
  if (/%2e|%2f|%5c/i.test(pathOnly)) return true;
  const segments = pathOnly.split('/');
  return segments.some((segment) => segment === '.' || segment === '..');
};

export const classifyGmailProxyRequest = (
  path: string,
  method: string
): AllowedGmailRequest | null => {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 3000 || hasUnsafePathSyntax(path)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(path, 'https://gmail.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'https://gmail.invalid' || url.hash) return null;

  const canonicalPath = `${url.pathname}${url.search}`;

  if (method === 'GET' && url.pathname === '/profile' && !url.search) {
    return { method: 'GET', operation: 'gmail_read', limit: 120, path: canonicalPath };
  }

  if (method === 'GET' && url.pathname === '/history'
    && hasOnlyParams(url, ['startHistoryId', 'maxResults', 'pageToken'])) {
    const count = Number(url.searchParams.get('maxResults'));
    const cursor = url.searchParams.get('startHistoryId') || '';
    const page = url.searchParams.get('pageToken');
    if (/^\d{1,30}$/.test(cursor) && Number.isInteger(count) && count >= 1 && count <= 500
      && (!page || pageTokenPattern.test(page))) {
      return { method: 'GET', operation: 'gmail_read', limit: 120, path: canonicalPath };
    }
  }

  if (method === 'POST' && url.pathname === '/threads/batch' && !url.search) {
    return { method: 'POST', operation: 'gmail_read', limit: 120, batch: true, path: canonicalPath };
  }

  const threadMatch = url.pathname.match(/^\/threads\/([^/]+)$/);
  if (
    method === 'GET'
    && threadMatch
    && idPattern.test(threadMatch[1])
    && hasOnlyParams(url, ['format'])
    && url.searchParams.get('format') === 'full'
  ) {
    return { method: 'GET', operation: 'gmail_read', limit: 120, path: canonicalPath };
  }

  if (
    method === 'GET'
    && (url.pathname === '/messages' || url.pathname === '/threads')
    && hasOnlyParams(url, ['maxResults', 'q', 'pageToken', ...(url.pathname === '/threads' ? ['includeSpamTrash'] : [])])
  ) {
    const maxResults = Number(url.searchParams.get('maxResults'));
    const query = url.searchParams.get('q') || '';
    const pageToken = url.searchParams.get('pageToken');
    const includeSpamTrash = url.searchParams.getAll('includeSpamTrash');
    if (
      Number.isInteger(maxResults)
      && maxResults >= 1
      && maxResults <= 100
      && query.length >= 1
      && query.length <= 1500
      && includeSpamTrash.length <= 1
      && includeSpamTrash.every(value => value === 'true' || value === 'false')
      && (!pageToken || pageTokenPattern.test(pageToken))
    ) {
      return { method: 'GET', operation: 'gmail_read', limit: 120, path: canonicalPath };
    }
  }

  const attachmentMatch = url.pathname.match(/^\/messages\/([^/]+)\/attachments\/([^/]+)$/);
  if (
    method === 'GET'
    && attachmentMatch
    && idPattern.test(attachmentMatch[1])
    && idPattern.test(attachmentMatch[2])
    && !url.search
  ) {
    return { method: 'GET', operation: 'gmail_attachment', limit: 30, path: canonicalPath };
  }

  const messageMatch = url.pathname.match(/^\/messages\/([^/]+)$/);
  if (
    method === 'GET'
    && messageMatch
    && idPattern.test(messageMatch[1])
    && hasOnlyParams(url, ['format', 'metadataHeaders'])
  ) {
    const format = url.searchParams.get('format');
    const metadataHeaders = url.searchParams.getAll('metadataHeaders');
    const validMetadata = format === 'metadata'
      && metadataHeaders.length > 0
      && metadataHeaders.every((header) => ['Subject', 'Date'].includes(header));
    if ((format === 'full' && metadataHeaders.length === 0) || validMetadata) {
      return { method: 'GET', operation: 'gmail_read', limit: 120, path: canonicalPath };
    }
  }

  if (method === 'POST' && !url.search && (url.pathname === '/drafts' || url.pathname === '/messages/send')) {
    return { method: 'POST', operation: 'gmail_write', limit: 30, path: canonicalPath };
  }

  return null;
};

export const MAX_GMAIL_THREAD_BATCH_SIZE = 25;

export const parseGmailThreadBatchRequest = (rawBody: string): string[] | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'ids' || !Array.isArray(record.ids)) return null;
  if (record.ids.length === 0 || record.ids.length > MAX_GMAIL_THREAD_BATCH_SIZE) return null;
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of record.ids) {
    if (typeof id !== 'string' || !idPattern.test(id)) return null;
    if (!seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  return uniqueIds;
};
