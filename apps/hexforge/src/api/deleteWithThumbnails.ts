import type { MutationResult } from './types';

export async function deleteWithThumbnails(
  id: string,
  deletion: PromiseLike<MutationResult & { data: { id: string } | null }>,
  cleanup: () => Promise<unknown> | undefined,
): Promise<MutationResult> {
  const { data, error } = await deletion;
  if (error) return { error };
  if (data?.id !== id) return { error: { message: 'Deletion was not confirmed.' } };

  // Storage failures cannot undo a committed database delete.
  try {
    await cleanup();
  } catch (cause) {
    console.error('Failed to remove thumbnails after deletion:', cause);
  }
  return { error: null };
}
