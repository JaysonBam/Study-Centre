import type { PublicProjectDto } from '@/api/types';

export const PUBLIC_PROJECT_CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_KEY_PREFIX = 'printing-status:v1:';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

type CachedProjectEnvelope = {
  savedAt: number;
  project: PublicProjectDto;
};

const getDefaultStorage = (): StorageLike | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

const cacheKey = (projectId: string) => `${CACHE_KEY_PREFIX}${projectId.trim().toUpperCase()}`;

const isPublicProjectDto = (value: unknown): value is PublicProjectDto => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PublicProjectDto>;
  return (
    typeof candidate.project_code === 'string' &&
    candidate.project_code.length > 0 &&
    typeof candidate.state === 'string' &&
    Array.isArray(candidate.parts) &&
    Boolean(candidate.payment && typeof candidate.payment === 'object') &&
    Boolean(candidate.part_summary && typeof candidate.part_summary === 'object')
  );
};

export function readCachedPublicProject(
  projectId: string | undefined,
  storage: StorageLike | null = getDefaultStorage(),
  now = Date.now(),
): PublicProjectDto | null {
  if (!projectId?.trim() || !storage) return null;
  const key = cacheKey(projectId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedProjectEnvelope>;
    if (
      typeof parsed?.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt) ||
      now - parsed.savedAt > PUBLIC_PROJECT_CACHE_TTL_MS ||
      now < parsed.savedAt - 60_000 ||
      !isPublicProjectDto(parsed.project)
    ) {
      storage.removeItem(key);
      return null;
    }
    return parsed.project;
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage cleanup errors in restricted browsing contexts.
    }
    return null;
  }
}

export function writeCachedPublicProject(
  projectId: string | undefined,
  project: PublicProjectDto,
  storage: StorageLike | null = getDefaultStorage(),
  now = Date.now(),
): void {
  if (!projectId?.trim() || !storage) return;
  try {
    const payload: CachedProjectEnvelope = { savedAt: now, project };
    storage.setItem(cacheKey(projectId), JSON.stringify(payload));
  } catch {
    // Ignore quota or private-browsing storage errors.
  }
}

export function clearCachedPublicProject(
  projectId: string | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!projectId?.trim() || !storage) return;
  try {
    storage.removeItem(cacheKey(projectId));
  } catch {
    // Ignore restricted browsing storage errors.
  }
}
