import type { LocalProjectFile, ProjectDescriptor } from '@study-centre/contracts/helper';
import type { Project } from '@/api/projectTypes';
import type { LocalHelperClient } from '@/api/helper';
import { projectFolderDescriptor } from '@/features/local-files/actions/projectFolderWorkflow';

type CachedProjectFiles = {
  files: LocalProjectFile[];
  updatedAt: number;
  pending: Promise<LocalProjectFile[]> | null;
};

const CACHE_TTL_MS = 10_000;
const cache = new Map<string, CachedProjectFiles>();

const descriptorCacheKey = (descriptor: ProjectDescriptor, client: LocalHelperClient): string =>
  `${client.baseUrl}:${JSON.stringify(descriptor)}`;

export const setCachedProjectFiles = (
  descriptor: ProjectDescriptor,
  client: LocalHelperClient,
  files: LocalProjectFile[],
): void => {
  const key = descriptorCacheKey(descriptor, client);
  cache.set(key, { files, updatedAt: Date.now(), pending: null });
};

export const getAvailableProjectFiles = async (
  project: Project,
  client: LocalHelperClient,
  forceRefresh = false,
): Promise<LocalProjectFile[]> => {
  const descriptor = projectFolderDescriptor(project);
  const key = descriptorCacheKey(descriptor, client);
  const existing = cache.get(key);
  if (existing?.pending) return existing.pending;
  if (existing && !forceRefresh && Date.now() - existing.updatedAt < CACHE_TTL_MS) return existing.files;

  const pending = (async () => {
    const resolution = await client.resolveProject(descriptor);
    if (resolution.status !== 'matched' && resolution.status !== 'created') return [];
    return (await client.listProjectFiles(resolution.projectKey)).files;
  })();
  cache.set(key, { files: existing?.files ?? [], updatedAt: existing?.updatedAt ?? 0, pending });

  try {
    const files = await pending;
    cache.set(key, { files, updatedAt: Date.now(), pending: null });
    return files;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
};
