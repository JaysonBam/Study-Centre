import { useCallback, useEffect, useRef, useState } from 'react';
import { getPublicProject } from '@/api/projects';
import type { PublicProjectDto } from '@/api/types';
import {
  clearCachedPublicProject,
  readCachedPublicProject,
  writeCachedPublicProject,
} from '../model/publicProjectCache';

export function usePublicProject(projectId: string | undefined) {
  const initialProject = useRef<PublicProjectDto | null | undefined>(undefined);
  if (initialProject.current === undefined) {
    initialProject.current = readCachedPublicProject(projectId);
  }
  const [project, setProject] = useState<PublicProjectDto | null>(initialProject.current);
  const [loading, setLoading] = useState(() => Boolean(projectId) && !initialProject.current);
  const [errorType, setErrorType] = useState<'not-found' | 'service' | ''>(() =>
    projectId ? '' : 'not-found',
  );
  const requestSequence = useRef(0);
  const hydratedProjectId = useRef<string | undefined>(projectId);

  const loadPublicProject = useCallback(
    async (background = false) => {
      const requestId = ++requestSequence.current;
      if (!projectId) {
        setProject(null);
        setErrorType('not-found');
        setLoading(false);
        return;
      }

      if (!background) setLoading(true);
      setErrorType('');

      try {
        const { data, error } = await getPublicProject(projectId);
        if (requestId !== requestSequence.current) return;
        if (error) throw error;
        const payload = Array.isArray(data) ? data[0] : data;
        if (!payload?.project_code) {
          clearCachedPublicProject(projectId);
          setProject(null);
          setErrorType('not-found');
          return;
        }
        const verified = payload as PublicProjectDto;
        writeCachedPublicProject(projectId, verified);
        setProject(verified);
      } catch (error) {
        if (requestId !== requestSequence.current) return;
        console.error('Unable to load public project status:', error);
        setProject(null);
        setErrorType('service');
      } finally {
        if (requestId === requestSequence.current) {
          setLoading(false);
        }
      }
    },
    [projectId],
  );

  const fetchPublicProject = useCallback(() => loadPublicProject(false), [loadPublicProject]);

  useEffect(() => {
    let hasCached = Boolean(initialProject.current);
    if (hydratedProjectId.current !== projectId) {
      hydratedProjectId.current = projectId;
      const cached = readCachedPublicProject(projectId);
      initialProject.current = cached;
      hasCached = Boolean(cached);
      setProject(cached);
      setLoading(Boolean(projectId) && !cached);
      setErrorType(projectId ? '' : 'not-found');
    }
    void loadPublicProject(hasCached);
    return () => {
      requestSequence.current += 1;
    };
  }, [loadPublicProject, projectId]);

  return { project, loading, errorType, fetchPublicProject };
}
