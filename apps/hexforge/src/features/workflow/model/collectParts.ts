import type { Part } from '@/api/projectTypes';

export async function collectParts(
  parts: Pick<Part, 'id' | 'partNumber' | 'partName'>[],
  collect: (id: string) => Promise<{ ok: boolean; errors: string[] }>,
) {
  const results = await Promise.allSettled(parts.map(async (part) => collect(part.id)));
  const failures: string[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value.ok) return;
    const part = parts[index];
    const reason =
      result.status === 'fulfilled'
        ? result.value.errors.join(' ')
        : result.reason instanceof Error
          ? result.reason.message
          : '';
    failures.push(`#${part.partNumber} ${part.partName}: ${reason || 'Collection was not confirmed.'}`);
  });
  return { confirmed: results.length - failures.length, failures };
}
