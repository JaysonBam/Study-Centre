import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, matchPath } from 'react-router-dom';
import type { Part, Project } from '@/api/projectTypes';
import {
  createProjectRecord,
  deleteProjectRecord,
  getProjects,
  getProjectById,
  getProjectSummaries,
  getActiveProjectCache,
  type ActiveProjectSnapshot,
  type ProjectSummary,
  transitionProjectRecord,
  updateProjectRecord,
  updateProjectNotesRecord,
} from '@/api/projects';
import {
  createPartRecord,
  createPartRecords,
  deletePartRecord,
  transitionPartRecord,
  updatePartRecord,
} from '@/api/parts';
import { removePartThumbnail, removeProjectPartThumbnails } from '@/api/storage';
import type { MutationResult } from '@/api/types';
import { normalizePartVerification } from '@/shared/model/partVerification';
import {
  filamentSourceToOwnFilament,
  normalizeFilamentSource,
} from '@/features/settings/model/filamentSource.ts';
import { withSyncedFilamentFlags } from '@/features/projects/context/filamentSync';
import {
  applyOptimisticPartTransition,
  applyOptimisticProjectTransition,
  rollbackFieldEdits,
  rollbackTransition,
} from '@/features/projects/context/optimisticTransitions';
import type { ProjectContextType } from '@/features/projects/context/types';
import { getNextProjectPriority } from '@/features/projects/model/projectPriority';
import { getAuthSession } from '@/api/auth';
import { readSnapshot, writeSnapshot } from '@/shared/lib/persistentReads';
import { onGmailInboxChange } from '@/shared/events/gmailInboxEvents';

const ProjectContext = createContext<ProjectContextType | undefined>(undefined);
const EDIT_SAVE_DEBOUNCE_MS = 600;

const DASHBOARD_EXCLUDED_STATES = new Set([
  'CLOSED',
  'CANCELLED',
  'READY_FOR_COLLECTION',
  'PARTIALLY_COLLECTED',
]);

const isDashboardSummaryProject = (state: Project['state']) => !DASHBOARD_EXCLUDED_STATES.has(state);

const toProjectSummary = (project: Project): ProjectSummary => ({
  id: project.id,
  state: project.state,
  priorityNumber: project.priorityNumber,
  studentName: project.studentName,
  studentNumber: project.studentNumber,
  email: project.email,
  course: project.course,
  lecturer: project.lecturer,
  createdAt: project.createdAt,
  printLabel: project.printLabel,
  parts: project.parts.map((part) => ({ printStatus: part.printStatus })),
});

type QueuedProjectUpdate = {
  updates: Partial<Project>;
  previousValues: Partial<Project>;
  timerId: number;
};

type QueuedPartUpdate = {
  projectId: string;
  updates: Partial<Part>;
  previousValues: Partial<Part>;
  timerId: number;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useProjects = () => {
  const context = useContext(ProjectContext);
  if (!context) {
    throw new Error('useProjects must be used within a ProjectProvider');
  }
  return context;
};

export const ProjectProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  const routeId = matchPath('/project/:id', pathname)?.params.id;
  const projectId = routeId && routeId !== 'new' ? routeId : undefined;
  const loadKey = projectId ? `project:${projectId}` : pathname;
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectSummaries, setProjectSummaries] = useState<ProjectSummary[]>([]);
  const dashboardSummariesRef = useRef<ProjectSummary[] | null>(null);
  const loadedProjectsRef = useRef(projects);
  const [loadedKey, setLoadedKey] = useState('');
  const loadGenerationRef = useRef(0);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projectsLoadError, setProjectsLoadError] = useState<string | null>(null);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const queuedProjectUpdatesRef = useRef<Map<string, QueuedProjectUpdate>>(new Map());
  const queuedPartUpdatesRef = useRef<Map<string, QueuedPartUpdate>>(new Map());
  const inFlightProjectFlushesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const inFlightPartFlushesRef = useRef<Map<string, { projectId: string; promise: Promise<boolean> }>>(
    new Map(),
  );
  const activeSnapshotsRef = useRef<Record<string, ActiveProjectSnapshot> | null>(null);
  const activeCheckAtRef = useRef(0);
  const activeCheckRef = useRef<Promise<void> | null>(null);
  const activeChecksEnabledRef = useRef(false);
  const pendingReconcilesRef = useRef<Set<string>>(new Set());
  const reconcileScheduledRef = useRef(false);
  const flushPendingReconcilesRef = useRef<() => void>(() => {});
  const writeGenerationRef = useRef(0);
  const projectWriteGenerationsRef = useRef<Map<string, number>>(new Map());
  const inFlightProjectWritesRef = useRef<Map<string, number>>(new Map());
  const writesInFlightRef = useRef(0);
  const currentPathRef = useRef(pathname);
  const mountedRef = useRef(true);
  useEffect(() => {
    currentPathRef.current = pathname;
  }, [pathname]);
  useEffect(() => {
    loadedProjectsRef.current = projects;
  }, [projects]);

  const applyProjectState = useCallback(
    (
      updater: (current: Project[]) => Project[],
      changedProjectId?: string,
      options: { invalidateVerifiedSnapshot?: boolean } = {},
    ) => {
      const invalidateVerified = options.invalidateVerifiedSnapshot ?? true;
      setProjects((current) => {
        const next = updater(current);
        loadedProjectsRef.current = next;
        if (changedProjectId) {
          const updated = next.find((project) => project.id === changedProjectId);
          if (activeSnapshotsRef.current && invalidateVerified) {
            // Never pair an unverified local edit with an old server version hash,
            // otherwise read_active_project_cache could treat the dirty copy as unchanged.
            delete activeSnapshotsRef.current[changedProjectId];
            activeCheckAtRef.current = 0;
          }
          if (dashboardSummariesRef.current) {
            const without = dashboardSummariesRef.current.filter((item) => item.id !== changedProjectId);
            dashboardSummariesRef.current =
              updated && isDashboardSummaryProject(updated.state)
                ? [...without, toProjectSummary(updated)]
                : without;
            if (currentPathRef.current === '/') {
              setProjectSummaries(dashboardSummariesRef.current);
            }
          }
        }
        return next;
      });
    },
    [],
  );

  const recordProjectWrite = useCallback((targetProjectId?: string) => {
    const nextGen = ++writeGenerationRef.current;
    if (targetProjectId) {
      projectWriteGenerationsRef.current.set(targetProjectId, nextGen);
    }
    return nextGen;
  }, []);

  const beginProjectWrite = useCallback(
    (targetProjectId?: string) => {
      recordProjectWrite(targetProjectId);
      writesInFlightRef.current++;
      if (targetProjectId) {
        inFlightProjectWritesRef.current.set(
          targetProjectId,
          (inFlightProjectWritesRef.current.get(targetProjectId) ?? 0) + 1,
        );
      }
      setPendingWrites((count) => count + 1);
    },
    [recordProjectWrite],
  );

  const endProjectWrite = useCallback(
    (targetProjectId?: string) => {
      if (targetProjectId) {
        recordProjectWrite(targetProjectId);
        const remaining = (inFlightProjectWritesRef.current.get(targetProjectId) ?? 1) - 1;
        if (remaining <= 0) inFlightProjectWritesRef.current.delete(targetProjectId);
        else inFlightProjectWritesRef.current.set(targetProjectId, remaining);
      }
      writesInFlightRef.current--;
      setPendingWrites((count) => Math.max(0, count - 1));
      if (writesInFlightRef.current === 0 && pendingReconcilesRef.current.size > 0) {
        flushPendingReconcilesRef.current();
      }
    },
    [recordProjectWrite],
  );

  useEffect(
    () =>
      onGmailInboxChange((change) => {
        if (change.type !== 'project' || change.threadId === undefined) return;
        recordProjectWrite(change.projectId);
        activeCheckAtRef.current = 0;
        if (change.deleted) {
          if (activeSnapshotsRef.current) delete activeSnapshotsRef.current[change.projectId];
          return;
        }
        applyProjectState(
          (current) =>
            current.map((project) =>
              project.id === change.projectId
                ? {
                    ...project,
                    gmailThreadId: change.threadId ?? null,
                    gmailAccountEmail:
                      change.accountEmail === undefined ? project.gmailAccountEmail : change.accountEmail,
                    priorityNumber:
                      change.priorityNumber == null ? project.priorityNumber : change.priorityNumber,
                  }
                : project,
            ),
          change.projectId,
        );
      }),
    [applyProjectState, recordProjectWrite],
  );

  const preloadActiveProjects = useCallback((force = false): Promise<void> => {
    if (activeCheckRef.current) return activeCheckRef.current;
    if (!force && Date.now() - activeCheckAtRef.current < 5 * 60 * 1000) return Promise.resolve();
    const generation = writeGenerationRef.current;
    const check = (async () => {
      const { data } = await getAuthSession();
      const ownerId = data.session?.user.id;
      if (!ownerId) return;
      const key = `active-projects-v1:${ownerId}`;
      const saved =
        activeSnapshotsRef.current ?? (await readSnapshot<Record<string, ActiveProjectSnapshot>>(key)) ?? {};
      const verified = await getActiveProjectCache(saved);
      const openId = matchPath('/project/:id', currentPathRef.current)?.params.id;
      const removedOpenProject =
        openId && saved[openId] && !verified[openId] ? await getProjectById(openId) : null;
      if (
        !mountedRef.current ||
        generation !== writeGenerationRef.current ||
        writesInFlightRef.current ||
        queuedProjectUpdatesRef.current.size ||
        queuedPartUpdatesRef.current.size
      )
        return;
      activeSnapshotsRef.current = verified;
      activeCheckAtRef.current = Date.now();
      const active = Object.values(verified).map((entry) => entry.project);
      setProjects((current) => {
        const next = [
          ...current.filter(
            (project) => !(project.id in verified) && (!removedOpenProject || project.id !== openId),
          ),
          ...active,
          ...(removedOpenProject?.projects ?? []),
        ];
        loadedProjectsRef.current = next;
        return next;
      });
      const summaries = active.map(toProjectSummary);
      dashboardSummariesRef.current = summaries;
      if (currentPathRef.current === '/') setProjectSummaries(summaries);
      await writeSnapshot(key, verified);
    })().catch((error) => {
      // A failed background check leaves on-demand project reads available.
      console.warn('Active projects could not be preloaded:', error);
    });
    activeCheckRef.current = check;
    void check.finally(() => {
      if (activeCheckRef.current === check) activeCheckRef.current = null;
    });
    return check;
  }, []);

  const hasQueuedUpdatesForProject = useCallback((targetProjectId: string) => {
    if (queuedProjectUpdatesRef.current.has(targetProjectId)) return true;
    for (const queued of queuedPartUpdatesRef.current.values()) {
      if (queued.projectId === targetProjectId) return true;
    }
    return false;
  }, []);

  const overlayQueuedEdits = useCallback((loaded: Project): Project => {
    const queuedProject = queuedProjectUpdatesRef.current.get(loaded.id);
    let next = queuedProject ? { ...loaded, ...queuedProject.updates } : loaded;
    let partsChanged = false;
    const nextParts = next.parts.map((part) => {
      const queuedPart = queuedPartUpdatesRef.current.get(part.id);
      if (!queuedPart) return part;
      partsChanged = true;
      return { ...part, ...queuedPart.updates };
    });
    if (partsChanged) next = { ...next, parts: nextParts };
    return next;
  }, []);

  const refreshProjects = useCallback(
    async (force = true) => {
      const generation = ++loadGenerationRef.current;
      const startWriteGeneration = writeGenerationRef.current;
      let cachedDashboard = pathname === '/' ? dashboardSummariesRef.current : null;
      let cachedProject = Boolean(
        projectId && loadedProjectsRef.current.some((project) => project.id === projectId),
      );
      setProjectsLoading(!cachedDashboard && !cachedProject);
      if (cachedProject) setLoadedKey(loadKey);
      if (cachedDashboard) {
        setProjectSummaries(
          cachedDashboard.map(
            (summary) => loadedProjectsRef.current.find((project) => project.id === summary.id) ?? summary,
          ),
        );
        setLoadedKey(loadKey);
      }

      let networkCompleted = false;
      // Hydrate warm snapshots in parallel with the network read so warm visits render
      // immediately while cold visits with an empty IndexedDB pay zero IDB startup wait.
      if (!cachedDashboard && !cachedProject && (pathname === '/' || projectId)) {
        void (async () => {
          try {
            const { data } = await getAuthSession();
            const ownerId = data.session?.user.id;
            if (
              !ownerId ||
              networkCompleted ||
              generation !== loadGenerationRef.current ||
              writeGenerationRef.current !== startWriteGeneration ||
              writesInFlightRef.current > 0
            ) {
              return;
            }
            const saved =
              activeSnapshotsRef.current ??
              (await readSnapshot<Record<string, ActiveProjectSnapshot>>(`active-projects-v1:${ownerId}`));
            if (
              !saved ||
              networkCompleted ||
              generation !== loadGenerationRef.current ||
              writeGenerationRef.current !== startWriteGeneration ||
              writesInFlightRef.current > 0
            ) {
              return;
            }
            activeSnapshotsRef.current = saved;
            const active = Object.values(saved).map((entry) => entry.project);
            if (active.length === 0) return;
            setProjects((current) => {
              const next = [...current.filter((project) => !(project.id in saved)), ...active];
              loadedProjectsRef.current = next;
              return next;
            });
            const summaries = active.map(toProjectSummary);
            dashboardSummariesRef.current = summaries;
            if (pathname === '/') {
              cachedDashboard = summaries;
              setProjectSummaries(summaries);
              setLoadedKey(loadKey);
              setProjectsLoading(false);
            } else if (projectId && saved[projectId]) {
              cachedProject = true;
              setLoadedKey(loadKey);
              setProjectsLoading(false);
            }
          } catch {
            // Ignore snapshot read issues; the network fetch is already in flight.
          }
        })();
      }

      try {
        setProjectsLoadError(null);
        if (
          projectId &&
          cachedProject &&
          !force &&
          activeSnapshotsRef.current?.[projectId] &&
          Date.now() - activeCheckAtRef.current < 5 * 60 * 1000
        )
          return;
        if (projectId || pathname === '/projects') {
          const result = await (projectId ? getProjectById(projectId) : getProjects());
          networkCompleted = true;
          if (generation !== loadGenerationRef.current) return;
          if (result.quoteSnapshotError)
            console.error('Failed to fetch quote snapshots:', result.quoteSnapshotError);
          if (result.printRunError) console.error('Failed to fetch print runs:', result.printRunError);
          const hasInterveningMutation =
            writesInFlightRef.current > 0 || writeGenerationRef.current !== startWriteGeneration;
          const staleMutatedIds = new Set<string>();
          for (const [mutatedId, mutatedGen] of projectWriteGenerationsRef.current.entries()) {
            if (mutatedGen > startWriteGeneration) staleMutatedIds.add(mutatedId);
          }
          for (const [inFlightId, count] of inFlightProjectWritesRef.current.entries()) {
            if (count > 0) staleMutatedIds.add(inFlightId);
          }
          if (projectId && hasInterveningMutation) {
            staleMutatedIds.add(projectId);
          }

          if (
            projectId &&
            staleMutatedIds.has(projectId) &&
            loadedProjectsRef.current.some((project) => project.id === projectId)
          ) {
            pendingReconcilesRef.current.add(projectId);
            if (writesInFlightRef.current === 0 && !hasQueuedUpdatesForProject(projectId)) {
              flushPendingReconcilesRef.current();
            }
          } else {
            const mergedProjects = result.projects.map(overlayQueuedEdits);
            const reconcilesToTrigger = Array.from(staleMutatedIds).filter((staleId) =>
              loadedProjectsRef.current.some((project) => project.id === staleId),
            );
            setProjects((current) => {
              const currentById = new Map(current.map((project) => [project.id, project]));
              const reconciled = mergedProjects.map((loaded) => {
                if (staleMutatedIds.has(loaded.id)) {
                  const local = currentById.get(loaded.id);
                  if (local) return local;
                }
                return loaded;
              });
              const next = projectId
                ? [...current.filter((project) => project.id !== projectId), ...reconciled]
                : reconciled;
              loadedProjectsRef.current = next;
              return next;
            });
            for (const staleId of reconcilesToTrigger) {
              pendingReconcilesRef.current.add(staleId);
            }
            if (
              reconcilesToTrigger.length > 0 &&
              writesInFlightRef.current === 0 &&
              reconcilesToTrigger.some((staleId) => !hasQueuedUpdatesForProject(staleId))
            ) {
              flushPendingReconcilesRef.current();
            }
          }
          if (projectId) {
            activeChecksEnabledRef.current = true;
            void preloadActiveProjects();
          }
        } else if (pathname === '/' || pathname === '/project/new') {
          const summaries = await getProjectSummaries(pathname === '/');
          networkCompleted = true;
          if (generation !== loadGenerationRef.current) return;
          const hasInterveningMutation =
            writesInFlightRef.current > 0 || writeGenerationRef.current !== startWriteGeneration;
          if (pathname === '/' && cachedDashboard && hasInterveningMutation) {
            return;
          }
          if (pathname === '/') dashboardSummariesRef.current = summaries;
          setProjectSummaries(summaries);
          if (pathname === '/') {
            activeChecksEnabledRef.current = true;
            void preloadActiveProjects();
            void import('@/pages/project/ProjectTimelinePage');
          }
        }
      } catch (error) {
        networkCompleted = true;
        if (generation !== loadGenerationRef.current) return;
        const message = error instanceof Error ? error.message : 'Unexpected project load failure.';
        console.error('Failed to refresh projects:', error);
        if (!cachedDashboard && !cachedProject) {
          setProjectsLoadError(message);
        }
      } finally {
        if (generation === loadGenerationRef.current) {
          setLoadedKey(loadKey);
          setProjectsLoading(false);
        }
      }
    },
    [projectId, pathname, loadKey, preloadActiveProjects, hasQueuedUpdatesForProject, overlayQueuedEdits],
  );
  const refreshProjectsRef = useRef(refreshProjects);
  useEffect(() => {
    refreshProjectsRef.current = refreshProjects;
  }, [refreshProjects]);

  const refreshProject = useCallback(
    async (targetProjectId: string, expectedGeneration?: number) => {
      if (expectedGeneration === undefined) setProjectsLoadError(null);
      try {
        const result = await getProjectById(targetProjectId);
        if (!mountedRef.current) return;
        if (
          expectedGeneration !== undefined &&
          (writeGenerationRef.current !== expectedGeneration || writesInFlightRef.current > 0)
        ) {
          // Keep the reconcile pending so server-derived state and print runs still
          // refresh once intervening edits or in-flight writes finish.
          pendingReconcilesRef.current.add(targetProjectId);
          if (writesInFlightRef.current === 0 && !hasQueuedUpdatesForProject(targetProjectId)) {
            flushPendingReconcilesRef.current();
          }
          return;
        }
        if (result.quoteSnapshotError)
          console.error('Failed to fetch quote snapshots:', result.quoteSnapshotError);
        if (result.printRunError) console.error('Failed to fetch print runs:', result.printRunError);
        const loaded = result.projects[0] ? overlayQueuedEdits(result.projects[0]) : undefined;
        applyProjectState(
          (current) =>
            loaded
              ? [...current.filter((project) => project.id !== targetProjectId), loaded]
              : current.filter((project) => project.id !== targetProjectId),
          targetProjectId,
        );
      } catch (error) {
        if (expectedGeneration === undefined) {
          const message = error instanceof Error ? error.message : 'Unexpected project load failure.';
          setProjectsLoadError(message);
        }
      }
    },
    [applyProjectState, hasQueuedUpdatesForProject, overlayQueuedEdits],
  );

  // Coalesce concurrent transitions (such as Collect All) in a microtask with zero
  // artificial timer delay once in-flight writes finish.
  const flushPendingReconciles = useCallback(() => {
    if (reconcileScheduledRef.current || pendingReconcilesRef.current.size === 0) return;
    reconcileScheduledRef.current = true;
    queueMicrotask(() => {
      reconcileScheduledRef.current = false;
      if (!mountedRef.current || writesInFlightRef.current > 0 || pendingReconcilesRef.current.size === 0) {
        return;
      }
      const projectIds = Array.from(pendingReconcilesRef.current);
      pendingReconcilesRef.current.clear();
      const generation = writeGenerationRef.current;
      for (const targetProjectId of projectIds) {
        void refreshProject(targetProjectId, generation);
      }
    });
  }, [refreshProject]);

  useEffect(() => {
    flushPendingReconcilesRef.current = flushPendingReconciles;
  }, [flushPendingReconciles]);

  const scheduleProjectReconcile = useCallback(
    (targetProjectId: string) => {
      pendingReconcilesRef.current.add(targetProjectId);
      if (writesInFlightRef.current === 0) {
        flushPendingReconciles();
      }
    },
    [flushPendingReconciles],
  );

  const recoverFailedSave = useCallback((failedProjectId?: string) => {
    if (failedProjectId && activeSnapshotsRef.current) {
      delete activeSnapshotsRef.current[failedProjectId];
    } else {
      activeSnapshotsRef.current = null;
    }
    dashboardSummariesRef.current = null;
    activeCheckAtRef.current = 0;
    return refreshProjectsRef.current();
  }, []);

  const trackMutation = useCallback(
    async (
      label: string,
      mutation: () => PromiseLike<MutationResult>,
      options?: { projectId?: string; onRollback?: () => void },
    ) => {
      beginProjectWrite(options?.projectId);
      setSyncError(null);

      try {
        const { error } = await mutation();
        if (error) {
          setSyncError(`${label}: ${error.message || 'Supabase rejected the change.'}`);
          options?.onRollback?.();
          await recoverFailedSave(options?.projectId);
          return false;
        }
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unexpected write failure.';
        setSyncError(`${label}: ${message}`);
        options?.onRollback?.();
        await recoverFailedSave(options?.projectId);
        return false;
      } finally {
        endProjectWrite(options?.projectId);
      }
    },
    [beginProjectWrite, endProjectWrite, recoverFailedSave],
  );

  const flushQueuedProjectUpdate = useCallback(
    (id: string) => {
      const queued = queuedProjectUpdatesRef.current.get(id);
      const existingFlush = inFlightProjectFlushesRef.current.get(id);
      if (!queued) return existingFlush ?? Promise.resolve(true);

      window.clearTimeout(queued.timerId);
      queuedProjectUpdatesRef.current.delete(id);

      const promise = (async () => {
        const previousOk = existingFlush ? await existingFlush : true;
        const saved = await trackMutation('Update project', () => updateProjectRecord(id, queued.updates), {
          projectId: id,
          onRollback: () => {
            const newerQueued = queuedProjectUpdatesRef.current.get(id);
            const superseded = newerQueued ? new Set(Object.keys(newerQueued.updates)) : undefined;
            applyProjectState(
              (current) =>
                current.map((project) =>
                  project.id === id
                    ? rollbackFieldEdits(project, queued.previousValues, superseded)
                    : project,
                ),
              id,
            );
          },
        });
        return previousOk && saved;
      })();

      inFlightProjectFlushesRef.current.set(id, promise);
      void promise.finally(() => {
        if (inFlightProjectFlushesRef.current.get(id) === promise) {
          inFlightProjectFlushesRef.current.delete(id);
        }
      });
      return promise;
    },
    [applyProjectState, trackMutation],
  );

  const flushQueuedPartUpdate = useCallback(
    (partId: string) => {
      const queued = queuedPartUpdatesRef.current.get(partId);
      const existingFlush = inFlightPartFlushesRef.current.get(partId)?.promise;
      if (!queued) return existingFlush ?? Promise.resolve(true);

      window.clearTimeout(queued.timerId);
      queuedPartUpdatesRef.current.delete(partId);

      const promise = (async () => {
        const previousOk = existingFlush ? await existingFlush : true;
        const saved = await trackMutation('Update part', () => updatePartRecord(partId, queued.updates), {
          projectId: queued.projectId,
          onRollback: () => {
            const newerQueued = queuedPartUpdatesRef.current.get(partId);
            const superseded = newerQueued ? new Set(Object.keys(newerQueued.updates)) : undefined;
            applyProjectState(
              (current) =>
                current.map((project) =>
                  project.id === queued.projectId
                    ? {
                        ...project,
                        parts: project.parts.map((part) =>
                          part.id === partId
                            ? rollbackFieldEdits(part, queued.previousValues, superseded)
                            : part,
                        ),
                      }
                    : project,
                ),
              queued.projectId,
            );
          },
        });
        return previousOk && saved;
      })();

      const entry = { projectId: queued.projectId, promise };
      inFlightPartFlushesRef.current.set(partId, entry);
      void promise.finally(() => {
        if (inFlightPartFlushesRef.current.get(partId) === entry) {
          inFlightPartFlushesRef.current.delete(partId);
        }
      });
      return promise;
    },
    [applyProjectState, trackMutation],
  );

  const queueProjectUpdate = useCallback(
    (id: string, updates: Partial<Project>, beforeProject?: Project) => {
      recordProjectWrite(id);
      const existing = queuedProjectUpdatesRef.current.get(id);
      if (existing) window.clearTimeout(existing.timerId);

      const previousValues: Partial<Project> = { ...(existing?.previousValues ?? {}) };
      if (beforeProject) {
        for (const key of Object.keys(updates) as Array<keyof Project>) {
          if (!(key in previousValues)) {
            (previousValues as Record<string, unknown>)[key] = beforeProject[key];
          }
        }
      }

      const queued: QueuedProjectUpdate = {
        updates: { ...(existing?.updates ?? {}), ...updates },
        previousValues,
        timerId: window.setTimeout(() => {
          void flushQueuedProjectUpdate(id);
        }, EDIT_SAVE_DEBOUNCE_MS),
      };

      queuedProjectUpdatesRef.current.set(id, queued);
    },
    [flushQueuedProjectUpdate, recordProjectWrite],
  );

  const queuePartUpdate = useCallback(
    (projectId: string, partId: string, updates: Partial<Part>, beforePart?: Part) => {
      recordProjectWrite(projectId);
      const existing = queuedPartUpdatesRef.current.get(partId);
      if (existing) window.clearTimeout(existing.timerId);

      const previousValues: Partial<Part> = { ...(existing?.previousValues ?? {}) };
      if (beforePart) {
        for (const key of Object.keys(updates) as Array<keyof Part>) {
          if (!(key in previousValues)) {
            (previousValues as Record<string, unknown>)[key] = beforePart[key];
          }
        }
      }

      const queued: QueuedPartUpdate = {
        projectId,
        updates: { ...(existing?.updates ?? {}), ...updates },
        previousValues,
        timerId: window.setTimeout(() => {
          void flushQueuedPartUpdate(partId);
        }, EDIT_SAVE_DEBOUNCE_MS),
      };

      queuedPartUpdatesRef.current.set(partId, queued);
    },
    [flushQueuedPartUpdate, recordProjectWrite],
  );

  const flushQueuedUpdatesForProject = useCallback(
    async (projectId: string) => {
      const partIds = new Set<string>();
      for (const [partId, queued] of queuedPartUpdatesRef.current.entries()) {
        if (queued.projectId === projectId) partIds.add(partId);
      }
      for (const [partId, inFlight] of inFlightPartFlushesRef.current.entries()) {
        if (inFlight.projectId === projectId) partIds.add(partId);
      }
      const partFlushes = Array.from(partIds).map((partId) => flushQueuedPartUpdate(partId));

      const results = await Promise.all([flushQueuedProjectUpdate(projectId), ...partFlushes]);

      return results.every(Boolean);
    },
    [flushQueuedPartUpdate, flushQueuedProjectUpdate],
  );

  const discardQueuedUpdatesForProject = useCallback((projectId: string) => {
    const queuedProject = queuedProjectUpdatesRef.current.get(projectId);
    if (queuedProject) {
      window.clearTimeout(queuedProject.timerId);
      queuedProjectUpdatesRef.current.delete(projectId);
    }

    Array.from(queuedPartUpdatesRef.current.entries()).forEach(([partId, queued]) => {
      if (queued.projectId !== projectId) return;
      window.clearTimeout(queued.timerId);
      queuedPartUpdatesRef.current.delete(partId);
    });
  }, []);

  const discardQueuedPartUpdate = useCallback((partId: string) => {
    const queuedPart = queuedPartUpdatesRef.current.get(partId);
    if (!queuedPart) return;
    window.clearTimeout(queuedPart.timerId);
    queuedPartUpdatesRef.current.delete(partId);
  }, []);

  useEffect(() => {
    void refreshProjects(false);
    return () => {
      loadGenerationRef.current += 1;
    };
  }, [refreshProjects]);

  useEffect(() => {
    mountedRef.current = true;
    const checkIfDue = () => {
      if (
        activeChecksEnabledRef.current &&
        document.visibilityState !== 'hidden' &&
        Date.now() - activeCheckAtRef.current >= 5 * 60 * 1000
      )
        void preloadActiveProjects();
    };
    const timer = window.setInterval(
      () => {
        if (activeChecksEnabledRef.current && document.visibilityState !== 'hidden')
          void preloadActiveProjects(true);
      },
      5 * 60 * 1000,
    );
    window.addEventListener('focus', checkIfDue);
    document.addEventListener('visibilitychange', checkIfDue);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', checkIfDue);
      document.removeEventListener('visibilitychange', checkIfDue);
    };
  }, [preloadActiveProjects]);

  useEffect(() => {
    const queuedProjectUpdates = queuedProjectUpdatesRef.current;
    const queuedPartUpdates = queuedPartUpdatesRef.current;

    return () => {
      queuedProjectUpdates.forEach((queued, projectId) => {
        window.clearTimeout(queued.timerId);
        void updateProjectRecord(projectId, queued.updates).then(({ error }) => {
          if (error) console.error('Failed to persist a pending project update during teardown:', error);
        });
      });
      queuedPartUpdates.forEach((queued, partId) => {
        window.clearTimeout(queued.timerId);
        void updatePartRecord(partId, queued.updates).then(({ error }) => {
          if (error) console.error('Failed to persist a pending part update during teardown:', error);
        });
      });
      queuedProjectUpdates.clear();
      queuedPartUpdates.clear();
    };
  }, []);

  // A verified working project is already usable on the first route render.
  // Waiting for the route-loading effect would mount a skeleton and then the editor.
  const readyWorkingProject = Boolean(
    projectId &&
    activeSnapshotsRef.current?.[projectId] &&
    Date.now() - activeCheckAtRef.current < 5 * 60 * 1000 &&
    projects.some((project) => project.id === projectId),
  );
  const getProject = (id: string) =>
    loadedKey === loadKey || (readyWorkingProject && id === projectId)
      ? projects.find((project) => project.id === id)
      : undefined;

  const generateProjectId = () => {
    let newId = '';
    do {
      newId = Math.random().toString(36).substring(2, 7).toUpperCase();
    } while (projects.some((p) => p.id === newId));
    return newId;
  };

  const addProject = async (data: Partial<Project>) => {
    const newId = generateProjectId();

    const assignedPriority = data.priorityNumber ?? getNextProjectPriority(projectSummaries);

    const newProject: Project = {
      id: newId,
      studentName: data.studentName || '',
      studentNumber: data.studentNumber || '',
      email: data.email || '',
      notes: data.notes || '',
      course: data.course || '',
      lecturer: data.lecturer || '',
      needsPayment: data.needsPayment ?? true,
      moduleOrLecturerPays: data.moduleOrLecturerPays ?? false,
      defaultFilamentSource: normalizeFilamentSource(data.defaultFilamentSource),
      receiptNumber: data.receiptNumber,
      paymentNote: data.paymentNote,
      paymentOverrideNote: data.paymentOverrideNote,
      printLabel: data.printLabel,
      state: data.state || 'INTAKE',
      parts: [],
      createdAt: new Date().toISOString(),
      archived: false,
      ...data,
      priorityNumber: assignedPriority,
    };

    setProjects((prev) => [...prev, newProject]);

    const { parts: _parts, quoteSnapshot: _quoteSnapshot, ...projectData } = newProject;
    void _parts;
    void _quoteSnapshot;
    const saved = await trackMutation('Create project', () => createProjectRecord(projectData), {
      projectId: newId,
    });
    if (!saved) {
      setProjects((prev) => prev.filter((project) => project.id !== newId));
      return null;
    }
    return newId;
  };

  const patchProjectLocal = useCallback(
    (id: string, data: Partial<Project>) => {
      applyProjectState((prev) => prev.map((p) => (p.id === id ? { ...p, ...data } : p)), id);
    },
    [applyProjectState],
  );

  const setProjectArchived = useCallback(
    async (id: string, archived: boolean, options?: { reconcile?: boolean }) => {
      const beforeProject = loadedProjectsRef.current.find((p) => p.id === id);
      const queued = queuedProjectUpdatesRef.current.get(id);
      if (queued && 'archived' in queued.updates) {
        const remaining = { ...queued.updates };
        delete remaining.archived;
        if (Object.keys(remaining).length === 0) {
          window.clearTimeout(queued.timerId);
          queuedProjectUpdatesRef.current.delete(id);
        } else {
          queued.updates = remaining;
        }
      }

      applyProjectState((prev) => prev.map((p) => (p.id === id ? { ...p, archived } : p)), id);
      const saved = await trackMutation(
        archived ? 'Archive project' : 'Revive project',
        () => updateProjectRecord(id, { archived }),
        {
          projectId: id,
          onRollback: () => {
            if (!beforeProject) return;
            applyProjectState(
              (prev) => prev.map((p) => (p.id === id ? { ...p, archived: beforeProject.archived } : p)),
              id,
            );
          },
        },
      );
      if (saved && options?.reconcile) {
        scheduleProjectReconcile(id);
      }
      return saved;
    },
    [applyProjectState, scheduleProjectReconcile, trackMutation],
  );

  const updateProject = (id: string, data: Partial<Project>) => {
    const updateData = { ...data };

    if ('state' in updateData) {
      delete updateData.state;
      console.warn('Direct project.state updates are blocked. Use transitionProjectState().');
    }

    if (updateData.moduleOrLecturerPays) {
      updateData.needsPayment = false;
    }

    if ('defaultFilamentSource' in updateData) {
      updateData.defaultFilamentSource = normalizeFilamentSource(updateData.defaultFilamentSource);
    }

    const beforeProject = loadedProjectsRef.current.find((p) => p.id === id);
    applyProjectState((prev) => prev.map((p) => (p.id === id ? { ...p, ...updateData } : p)), id);
    queueProjectUpdate(id, updateData, beforeProject);
  };

  const saveProjectNotes = async (id: string, notes: string) => {
    if (!(await flushQueuedProjectUpdate(id))) return false;
    const saved = await trackMutation('Save project notes', () => updateProjectNotesRecord(id, notes), {
      projectId: id,
    });
    if (saved)
      applyProjectState(
        (current) => current.map((project) => (project.id === id ? { ...project, notes } : project)),
        id,
      );
    return saved;
  };

  const deleteProject = async (id: string) => {
    const project = getProject(id);
    if (!project) {
      return false;
    }

    discardQueuedUpdatesForProject(id);
    pendingReconcilesRef.current.delete(id);

    const thumbnailCleanup = removeProjectPartThumbnails(project.parts).catch((error) => {
      console.error('Failed to remove project thumbnails:', error);
    });

    applyProjectState((prev) => prev.filter((p) => p.id !== id), id);
    const deleted = await trackMutation('Delete project', () => deleteProjectRecord(id), {
      projectId: id,
      onRollback: () => {
        applyProjectState(
          (prev) => (prev.some((existing) => existing.id === id) ? prev : [...prev, project]),
          id,
        );
      },
    });
    await thumbnailCleanup;
    return deleted;
  };

  const addPart = (projectId: string) => {
    const partId = crypto.randomUUID();
    const project = getProject(projectId);
    if (!project) return;
    const defaultFilamentSource = normalizeFilamentSource(project.defaultFilamentSource);

    const newPart: Part = {
      id: partId,
      partNumber: project.parts.length + 1,
      partName: `Part ${project.parts.length + 1}`,
      primaryMaterial: '',
      primaryBrand: '',
      expanded: true,
      specialInstruction: '',
      primaryFilamentSource: defaultFilamentSource,
      primaryOwnFilament: filamentSourceToOwnFilament(defaultFilamentSource),
      primaryEstimatedWeight: 0,
      primaryMaterialCost: 0,
      primaryServiceCost: 0,
      printStatus: 'DRAFT',
    };

    applyProjectState(
      (prev) =>
        prev.map((p) => {
          if (p.id !== projectId) return p;
          return { ...p, parts: [...p.parts, newPart] };
        }),
      projectId,
    );

    void trackMutation('Add part', () => createPartRecord(projectId, newPart), {
      projectId,
      onRollback: () => {
        applyProjectState(
          (prev) =>
            prev.map((p) =>
              p.id === projectId ? { ...p, parts: p.parts.filter((part) => part.id !== partId) } : p,
            ),
          projectId,
        );
      },
    });
  };

  const updatePart = (projectId: string, partId: string, data: Partial<Part>) => {
    const updateData = withSyncedFilamentFlags(data);

    if ('printStatus' in updateData) {
      delete updateData.printStatus;
      console.warn('Direct part.printStatus updates are blocked. Use transitionPartStatus().');
    }

    const beforePart = loadedProjectsRef.current
      .find((p) => p.id === projectId)
      ?.parts.find((part) => part.id === partId);

    applyProjectState(
      (prev) =>
        prev.map((p) => {
          if (p.id !== projectId) return p;
          return {
            ...p,
            parts: p.parts.map((part) => (part.id === partId ? { ...part, ...updateData } : part)),
          };
        }),
      projectId,
    );

    queuePartUpdate(projectId, partId, updateData, beforePart);
  };

  const deletePart = (projectId: string, partId: string) => {
    discardQueuedPartUpdate(partId);

    const existingProject = loadedProjectsRef.current.find((p) => p.id === projectId);
    const removedIndex = existingProject?.parts.findIndex((p) => p.id === partId) ?? -1;
    const removedPart = removedIndex >= 0 ? existingProject?.parts[removedIndex] : undefined;

    (async () => {
      try {
        if (removedPart?.imageUrl) await removePartThumbnail(removedPart.imageUrl);
      } catch (e) {
        console.error('Failed to remove part thumbnail:', e);
      }
    })();

    applyProjectState(
      (prev) =>
        prev.map((p) => {
          if (p.id !== projectId) return p;
          return { ...p, parts: p.parts.filter((part) => part.id !== partId) };
        }),
      projectId,
    );

    void trackMutation('Delete part', () => deletePartRecord(partId), {
      projectId,
      onRollback: () => {
        if (!removedPart) return;
        applyProjectState(
          (prev) =>
            prev.map((p) => {
              if (p.id !== projectId || p.parts.some((part) => part.id === partId)) return p;
              const nextParts = [...p.parts];
              const insertAt = Math.min(Math.max(removedIndex, 0), nextParts.length);
              nextParts.splice(insertAt, 0, removedPart);
              return { ...p, parts: nextParts };
            }),
          projectId,
        );
      },
    });
  };

  const addExtractedParts = async (projectId: string, extractedParts: Partial<Part>[]) => {
    const project = getProject(projectId);
    if (!project) return false;

    const newParts: Part[] = extractedParts.map((ep, index) =>
      normalizePartVerification({
        ...withSyncedFilamentFlags({
          primaryFilamentSource: ep.primaryFilamentSource ?? project.defaultFilamentSource,
          primaryOwnFilament: ep.primaryOwnFilament,
          secondaryFilamentSource:
            ep.secondaryFilamentSource ?? (ep.secondaryMaterial ? project.defaultFilamentSource : undefined),
          secondaryOwnFilament: ep.secondaryOwnFilament,
        }),
        id: crypto.randomUUID(),
        partNumber: project.parts.length + index + 1,
        partName: ep.partName || `Part ${project.parts.length + index + 1}`,
        primaryMaterial: ep.primaryMaterial || '',
        primaryBrand: ep.primaryBrand || '',
        expanded: true,
        specialInstruction: ep.specialInstruction || '',

        secondaryMaterial: ep.secondaryMaterial,
        secondaryBrand: ep.secondaryBrand,
        secondaryEstimatedWeight: ep.secondaryEstimatedWeight,
        secondaryWeight: ep.secondaryWeight,
        secondaryMaterialCost: ep.secondaryMaterialCost,
        secondaryServiceCost: ep.secondaryServiceCost,
        secondaryLength: ep.secondaryLength,
        imageUrl: ep.imageUrl,
        primaryEstimatedWeight: ep.primaryEstimatedWeight || 0,
        primaryWeight: ep.primaryWeight,
        primaryLength: ep.primaryLength,
        printingTime: ep.printingTime,
        sourceFilePath: ep.sourceFilePath,
        primaryMaterialCost: ep.primaryMaterialCost || 0,
        primaryServiceCost: ep.primaryServiceCost || 0,
        printStatus: ep.printStatus || 'DRAFT',
        checkedBy: ep.checkedBy,
      } as Part),
    );

    applyProjectState(
      (prev) =>
        prev.map((p) => {
          if (p.id !== projectId) return p;
          return { ...p, parts: [...p.parts, ...newParts] };
        }),
      projectId,
    );

    if (newParts.length) {
      const insertedPartIds = new Set(newParts.map((part) => part.id));
      const insertedParts = newParts.map((np) => ({ ...np, projectId }));
      return trackMutation('Add extracted parts', () => createPartRecords(insertedParts), {
        projectId,
        onRollback: () => {
          applyProjectState(
            (prev) =>
              prev.map((p) =>
                p.id === projectId
                  ? { ...p, parts: p.parts.filter((part) => !insertedPartIds.has(part.id)) }
                  : p,
              ),
            projectId,
          );
        },
      });
    }
    return true;
  };

  const rollback = (id: string, before: Project | undefined, partId?: string) => {
    if (before) {
      applyProjectState(
        (current) =>
          current.map((project) =>
            project.id === id ? rollbackTransition(project, before, partId) : project,
          ),
        id,
      );
    }
    scheduleProjectReconcile(id);
  };

  const transitionProjectState: ProjectContextType['transitionProjectState'] = async ({
    projectId,
    action,
    technicianName,
    reason,
    overrideNote,
    printLabel,
    reconcile = true,
  }) => {
    const before = loadedProjectsRef.current.find((project) => project.id === projectId);
    beginProjectWrite(projectId);
    applyProjectState(
      (current) =>
        applyOptimisticProjectTransition(current, {
          projectId,
          action,
          printLabel,
        }),
      projectId,
    );

    setSyncError(null);

    try {
      const queuedSavesOk = await flushQueuedUpdatesForProject(projectId);
      if (!queuedSavesOk) {
        rollback(projectId, before);
        return { ok: false, errors: ['Pending project edits could not be saved. Please try again.'] };
      }

      const { data, error } = await transitionProjectRecord({
        projectId,
        action,
        technicianName,
        reason,
        overrideNote,
        printLabel,
      });

      if (error) {
        console.error('Project transition RPC failed:', error);
        setSyncError(`Project transition: ${error.message}`);
        rollback(projectId, before);
        return { ok: false, errors: [error.message] };
      }

      const payload = Array.isArray(data) ? data[0] : data;
      if (!payload?.ok) {
        rollback(projectId, before);
        return {
          ok: false,
          errors: Array.isArray(payload?.errors) ? payload.errors : ['Transition rejected.'],
          warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
        };
      }

      if (action === 'ISSUE_QUOTE') {
        await refreshProject(projectId);
      } else if (reconcile) {
        scheduleProjectReconcile(projectId);
      }
      return {
        ok: true,
        errors: [],
        warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected transition failure.';
      setSyncError(`Project transition: ${message}`);
      rollback(projectId, before);
      return { ok: false, errors: [message] };
    } finally {
      endProjectWrite(projectId);
    }
  };

  const transitionPartStatus: ProjectContextType['transitionPartStatus'] = async ({
    projectId,
    partId,
    action,
    technicianName,
    machineName,
    reason,
  }) => {
    const before = loadedProjectsRef.current.find((project) => project.id === projectId);
    beginProjectWrite(projectId);
    applyProjectState(
      (current) =>
        applyOptimisticPartTransition(current, {
          projectId,
          partId,
          action,
          technicianName,
          machineName,
          reason,
        }),
      projectId,
    );

    setSyncError(null);

    try {
      const [queuedProjectSavesOk, queuedPartSaveOk] = await Promise.all([
        flushQueuedProjectUpdate(projectId),
        flushQueuedPartUpdate(partId),
      ]);
      if (!queuedProjectSavesOk || !queuedPartSaveOk) {
        rollback(projectId, before, partId);
        return { ok: false, errors: ['Pending part edits could not be saved. Please try again.'] };
      }

      const { data, error } = await transitionPartRecord({
        projectId,
        partId,
        action,
        technicianName,
        machineName,
        reason,
      });

      if (error) {
        console.error('Part transition RPC failed:', error);
        setSyncError(`Part transition: ${error.message}`);
        rollback(projectId, before, partId);
        return { ok: false, errors: [error.message] };
      }

      const payload = Array.isArray(data) ? data[0] : data;
      if (!payload?.ok) {
        rollback(projectId, before, partId);
        return {
          ok: false,
          errors: Array.isArray(payload?.errors) ? payload.errors : ['Transition rejected.'],
          warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
        };
      }

      scheduleProjectReconcile(projectId);
      return {
        ok: true,
        errors: [],
        warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected transition failure.';
      setSyncError(`Part transition: ${message}`);
      rollback(projectId, before, partId);
      return { ok: false, errors: [message] };
    } finally {
      endProjectWrite(projectId);
    }
  };

  return (
    <ProjectContext.Provider
      value={{
        projects,
        projectSummaries,
        projectsLoading: !readyWorkingProject && (projectsLoading || loadedKey !== loadKey),
        projectsLoadError,
        syncStatus: { saving: pendingWrites > 0, error: syncError },
        clearSyncError: () => setSyncError(null),
        getProject,
        refreshProjects,
        addProject,
        updateProject,
        patchProjectLocal,
        setProjectArchived,
        saveProjectNotes,
        deleteProject,
        addPart,
        updatePart,
        deletePart,
        addExtractedParts,
        transitionProjectState,
        transitionPartStatus,
      }}
    >
      {children}
    </ProjectContext.Provider>
  );
};
