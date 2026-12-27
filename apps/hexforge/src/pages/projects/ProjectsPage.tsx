import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/shared/ui/Button';
import { Card } from '@/shared/ui/Card';
import { StateBadge } from '@/features/workflow/components/StateBadge';
import { useProjects } from '@/features/projects/context/ProjectContext';
import { projectStateMeta } from '@/features/workflow/model/operations';
import type { Project, ProjectState } from '@/api/projectTypes';
import {
  downloadCollectionReportXlsx,
  getCollectionReportRows,
  getPartCollectionTimestamp,
} from '@/features/reports/lib/collectionReportXlsx';
import {
  ArrowRight,
  Calendar,
  ChevronDown,
  Download,
  FileSpreadsheet,
  ListFilter,
  Search,
  X,
} from 'lucide-react';

const VIRTUALIZE_THRESHOLD = 60;
const OVERSCAN_ROWS = 8;
const DEFAULT_ROW_PITCH = 74;
const ROW_GAP_PX = 10;

const stateOptions: { label: string; value: ProjectState }[] = [
  ...Object.entries(projectStateMeta).map(([value, meta]) => ({
    label: meta.label,
    value: value as ProjectState,
  })),
];

const formatMonthValue = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

const formatMonthLabel = (monthValue: string) => {
  const [year, month] = monthValue.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
};

const computeCollectionMonthOptions = (projects: Project[]) => {
  const monthSet = new Set<string>();

  for (const project of projects) {
    for (const part of project.parts) {
      if (part.printStatus !== 'COLLECTED') continue;
      const timestamp = getPartCollectionTimestamp(project, part);
      if (timestamp) {
        monthSet.add(formatMonthValue(timestamp));
      }
    }
  }

  const months = [...monthSet].sort((a, b) => b.localeCompare(a));
  return months.length > 0 ? months : [formatMonthValue(new Date())];
};

export const ProjectsPage = () => {
  const navigate = useNavigate();
  const { projects, projectsLoading, projectsLoadError } = useProjects();
  const [search, setSearch] = useState('');
  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
  const [selectedStates, setSelectedStates] = useState<Set<ProjectState>>(
    () => new Set(stateOptions.map((option) => option.value)),
  );
  const [stateFilterOpen, setStateFilterOpen] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [selectedReportMonth, setSelectedReportMonth] = useState(() => formatMonthValue(new Date()));
  const [reportExporting, setReportExporting] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const stateFilterRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [measuredHeights, setMeasuredHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [viewportWindow, setViewportWindow] = useState(() => ({
    startOffset: 0,
    height: typeof window === 'undefined' ? 900 : window.innerHeight,
  }));

  useEffect(() => {
    if (!stateFilterOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!stateFilterRef.current?.contains(event.target as Node)) {
        setStateFilterOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setStateFilterOpen(false);
    };

    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [stateFilterOpen]);

  const indexedProjects = useMemo(
    () =>
      [...projects]
        .sort((a, b) => b.priorityNumber - a.priorityNumber || b.createdAt.localeCompare(a.createdAt))
        .map((project) => ({
          project,
          year: new Date(project.createdAt).getFullYear(),
          searchFields: [
            project.id,
            project.studentName,
            project.studentNumber,
            project.course,
            project.lecturer,
            project.printLabel,
          ]
            .filter((value): value is string => Boolean(value))
            .map((value) => value.toLowerCase()),
        })),
    [projects],
  );

  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    let minYear = currentYear;
    let maxYear = currentYear;

    for (const entry of indexedProjects) {
      if (!Number.isFinite(entry.year)) continue;
      if (entry.year < minYear) minYear = entry.year;
      if (entry.year > maxYear) maxYear = entry.year;
    }

    return Array.from({ length: maxYear - minYear + 1 }, (_, index) => maxYear - index);
  }, [indexedProjects]);

  const collectionMonthOptions = useMemo(
    () => (reportModalOpen ? computeCollectionMonthOptions(projects) : []),
    [projects, reportModalOpen],
  );

  const reportRows = useMemo(
    () => (reportModalOpen ? getCollectionReportRows(projects, selectedReportMonth) : []),
    [projects, reportModalOpen, selectedReportMonth],
  );

  const visibleProjects = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    const result: Project[] = [];

    for (const entry of indexedProjects) {
      if (entry.year !== selectedYear) continue;
      if (!selectedStates.has(entry.project.state)) continue;
      if (normalizedSearch && !entry.searchFields.some((value) => value.includes(normalizedSearch))) continue;
      result.push(entry.project);
    }

    return result;
  }, [indexedProjects, search, selectedStates, selectedYear]);

  const isListVirtualized =
    !projectsLoading && !projectsLoadError && visibleProjects.length > VIRTUALIZE_THRESHOLD;

  useEffect(() => {
    const scrollParent = listRef.current?.closest('main');
    if (scrollParent && scrollParent.scrollTop > 0) {
      scrollParent.scrollTop = 0;
    }
    setViewportWindow((current) => (current.startOffset === 0 ? current : { ...current, startOffset: 0 }));
  }, [search, selectedStates, selectedYear]);

  useEffect(() => {
    if (!isListVirtualized) return;
    const listElement = listRef.current;
    if (!listElement) return;
    const scrollParent = listElement.closest('main');
    let lastWidth = Math.round(listElement.getBoundingClientRect().width);
    let frameId = 0;

    const measureWindow = () => {
      frameId = 0;
      const listRect = listElement.getBoundingClientRect();
      const startOffset = scrollParent
        ? Math.max(0, scrollParent.getBoundingClientRect().top - listRect.top)
        : Math.max(0, -listRect.top);
      const height = scrollParent ? scrollParent.clientHeight || window.innerHeight : window.innerHeight;
      setViewportWindow((current) =>
        Math.abs(current.startOffset - startOffset) >= DEFAULT_ROW_PITCH / 2 || current.height !== height
          ? { startOffset, height }
          : current,
      );
    };

    const scheduleMeasure = () => {
      if (!frameId) frameId = window.requestAnimationFrame(measureWindow);
    };

    measureWindow();

    const scrollTarget: EventTarget = scrollParent ?? window;
    scrollTarget.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure);
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            const nextWidth = Math.round(listElement.getBoundingClientRect().width);
            if (nextWidth > 0 && nextWidth !== lastWidth) {
              lastWidth = nextWidth;
              setMeasuredHeights((current) => (current.size === 0 ? current : new Map()));
            }
            scheduleMeasure();
          })
        : null;
    if (resizeObserver) {
      resizeObserver.observe(listElement);
      if (scrollParent) resizeObserver.observe(scrollParent);
    }

    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      scrollTarget.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      resizeObserver?.disconnect();
    };
  }, [isListVirtualized]);

  const { renderedProjects, topSpacerHeight, bottomSpacerHeight } = useMemo(() => {
    if (!isListVirtualized) {
      return { renderedProjects: visibleProjects, topSpacerHeight: 0, bottomSpacerHeight: 0 };
    }

    const overscanPx = OVERSCAN_ROWS * DEFAULT_ROW_PITCH;
    const windowStart = Math.max(0, viewportWindow.startOffset - overscanPx);
    const windowEnd = viewportWindow.startOffset + viewportWindow.height + overscanPx;
    let offset = 0;
    let startIndex = 0;
    let foundStart = false;
    let topSpacer = 0;
    let endIndex = visibleProjects.length;
    let bottomSpacer = 0;

    for (let index = 0; index < visibleProjects.length; index += 1) {
      const pitch = measuredHeights.get(visibleProjects[index].id) ?? DEFAULT_ROW_PITCH;
      const nextOffset = offset + pitch;
      if (!foundStart && nextOffset > windowStart) {
        startIndex = index;
        topSpacer = offset;
        foundStart = true;
      }
      if (foundStart && offset >= windowEnd) {
        endIndex = index;
        for (let tail = index; tail < visibleProjects.length; tail += 1) {
          bottomSpacer += measuredHeights.get(visibleProjects[tail].id) ?? DEFAULT_ROW_PITCH;
        }
        break;
      }
      offset = nextOffset;
    }

    if (!foundStart && visibleProjects.length > 0) {
      startIndex = visibleProjects.length - 1;
      const lastPitch = measuredHeights.get(visibleProjects[startIndex].id) ?? DEFAULT_ROW_PITCH;
      topSpacer = Math.max(0, offset - lastPitch);
      endIndex = visibleProjects.length;
    }

    return {
      renderedProjects: visibleProjects.slice(startIndex, endIndex),
      topSpacerHeight: topSpacer,
      bottomSpacerHeight: bottomSpacer,
    };
  }, [
    isListVirtualized,
    measuredHeights,
    viewportWindow.height,
    viewportWindow.startOffset,
    visibleProjects,
  ]);

  useLayoutEffect(() => {
    if (!isListVirtualized) return;
    const listElement = listRef.current;
    if (!listElement) return;
    const scrollParent = listElement.closest('main');
    const topEdge = scrollParent ? scrollParent.getBoundingClientRect().top : 0;
    let nextHeights: Map<string, number> | null = null;
    let scrollAdjustment = 0;

    for (const child of Array.from(listElement.children)) {
      const element = child as HTMLElement;
      const id = element.dataset.projectId;
      if (!id) continue;
      const rect = element.getBoundingClientRect();
      const measured = Math.round(rect.height) + ROW_GAP_PX;
      if (measured < 40) continue;
      const previous = measuredHeights.get(id);
      if (previous !== measured) {
        if (!nextHeights) nextHeights = new Map(measuredHeights);
        nextHeights.set(id, measured);
        if (rect.bottom <= topEdge) {
          scrollAdjustment += measured - (previous ?? DEFAULT_ROW_PITCH);
        }
      }
    }

    if (scrollAdjustment !== 0 && (scrollAdjustment > 0 || bottomSpacerHeight > 0)) {
      if (scrollParent) scrollParent.scrollTop += scrollAdjustment;
      else window.scrollBy(0, scrollAdjustment);
    }
    if (nextHeights) {
      setMeasuredHeights(nextHeights);
    }
  }, [bottomSpacerHeight, isListVirtualized, measuredHeights, renderedProjects]);

  const handleOpenProject = useCallback(
    (projectId: string) => {
      navigate(`/project/${projectId}`);
    },
    [navigate],
  );

  const toggleState = (state: ProjectState) => {
    setSelectedStates((currentStates) => {
      const nextStates = new Set(currentStates);
      if (nextStates.has(state)) {
        nextStates.delete(state);
      } else {
        nextStates.add(state);
      }
      return nextStates;
    });
  };

  const allStatesSelected = selectedStates.size === stateOptions.length;
  const stateFilterLabel = allStatesSelected
    ? 'States'
    : `${selectedStates.size} of ${stateOptions.length} states`;

  const openReportModal = () => {
    const months = computeCollectionMonthOptions(projects);
    setSelectedReportMonth((currentMonth) => (months.includes(currentMonth) ? currentMonth : months[0]));
    setReportError(null);
    setReportModalOpen(true);
  };

  const handleReportDownload = async () => {
    setReportExporting(true);
    setReportError(null);

    try {
      await downloadCollectionReportXlsx(reportRows, selectedReportMonth);
      setReportModalOpen(false);
    } catch (error) {
      setReportError(error instanceof Error ? error.message : 'Failed to create the Excel report.');
    } finally {
      setReportExporting(false);
    }
  };

  return (
    <div
      data-performance-screen="projects"
      data-performance-ready={!projectsLoading && !projectsLoadError}
      className="flex w-full flex-col gap-5"
    >
      <section className="forge-panel flex flex-col gap-3 p-4">
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] xl:items-center">
          <div className="relative min-w-0">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sky-600 dark:text-sky-400"
              size={17}
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search project code, student, module, lecturer, collection code"
              className="forge-command-input h-10 w-full pl-10 pr-3 text-sm font-semibold"
            />
          </div>

          <div ref={stateFilterRef} className="relative">
            <button
              type="button"
              onClick={() => setStateFilterOpen((open) => !open)}
              className="forge-command-input flex h-10 min-w-[210px] items-center gap-2 px-3 text-left text-sm font-semibold"
              aria-haspopup="menu"
              aria-expanded={stateFilterOpen}
            >
              <ListFilter className="shrink-0 text-sky-600 dark:text-sky-400" size={15} />
              <span className="min-w-0 flex-1 truncate">{stateFilterLabel}</span>
              <ChevronDown
                className={`shrink-0 text-slate-500 dark:text-slate-400 transition-transform ${stateFilterOpen ? 'rotate-180' : ''}`}
                size={16}
              />
            </button>

            {stateFilterOpen && (
              <div
                className="forge-modal absolute left-0 top-full z-30 mt-2 w-[min(20rem,calc(100vw-2rem))] overflow-hidden"
                role="menu"
                aria-label="Filter projects by state"
              >
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-700 px-3 py-2.5">
                  <div>
                    <div className="text-xs font-black uppercase tracking-[0.12em] text-slate-700 dark:text-slate-300">
                      Project states
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {selectedStates.size} selected
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedStates(
                        allStatesSelected
                          ? new Set<ProjectState>()
                          : new Set(stateOptions.map((option) => option.value)),
                      )
                    }
                    className="rounded-md px-2 py-1 text-xs font-black text-sky-700 dark:text-sky-300 transition hover:bg-sky-50 dark:hover:bg-sky-950/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                  >
                    {allStatesSelected ? 'Clear' : 'Select all'}
                  </button>
                </div>

                <div className="max-h-72 overflow-y-auto p-2">
                  {stateOptions.map((option) => (
                    <label
                      key={option.value}
                      className="flex cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-sm font-semibold text-slate-800 dark:text-slate-200 transition hover:bg-sky-50 dark:hover:bg-sky-950/40"
                    >
                      <input
                        type="checkbox"
                        checked={selectedStates.has(option.value)}
                        onChange={() => toggleState(option.value)}
                        className="h-4 w-4 rounded border-slate-400 dark:border-slate-600 accent-sky-600"
                      />
                      <StateBadge state={option.value} />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="relative">
            <Calendar
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sky-600 dark:text-sky-400"
              size={15}
            />
            <select
              id="projects-year-filter"
              value={selectedYear}
              onChange={(event) => setSelectedYear(Number(event.target.value))}
              className="forge-command-input h-10 min-w-[150px] appearance-none pl-10 pr-10 text-sm font-semibold"
            >
              {yearOptions.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-slate-400"
              size={16}
            />
          </div>

          <span className="forge-pill px-3 py-1 text-xs text-slate-700 dark:text-slate-300">
            {visibleProjects.length} shown
          </span>

          <Button type="button" variant="outline" className="gap-2" onClick={openReportModal}>
            <Download size={16} />
            Download report
          </Button>
        </div>
      </section>

      <section className="space-y-2.5">
        {projectsLoading ? (
          <ProjectsListSkeleton />
        ) : projectsLoadError ? (
          <div className="rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-100 dark:bg-rose-950/55 px-6 py-5 text-sm font-bold text-rose-900 dark:text-rose-200">
            {projectsLoadError}
          </div>
        ) : visibleProjects.length === 0 ? (
          <div className="forge-empty px-6 py-10 text-center text-sm font-semibold">
            No projects match the current year, search, and selected states.
          </div>
        ) : (
          <div
            ref={listRef}
            className="flex flex-col gap-2.5"
            style={
              isListVirtualized
                ? { paddingTop: `${topSpacerHeight}px`, paddingBottom: `${bottomSpacerHeight}px` }
                : undefined
            }
          >
            {renderedProjects.map((project) => (
              <ProjectListRow key={project.id} project={project} onOpen={handleOpenProject} />
            ))}
          </div>
        )}
      </section>

      {reportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 px-4 py-6 backdrop-blur-[2px]">
          <div className="forge-modal w-full max-w-md">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-700 px-5 py-4">
              <div className="flex min-w-0 gap-3">
                <div className="forge-stamp flex h-10 w-10 shrink-0 items-center justify-center text-white">
                  <FileSpreadsheet size={19} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-black text-slate-950 dark:text-slate-100">
                    Download collection report
                  </h2>
                  <p className="mt-1 text-sm font-medium text-slate-600 dark:text-slate-400">
                    Select the collection month to export as a formatted Excel sheet.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReportModalOpen(false)}
                className="rounded-md p-1.5 text-slate-500 dark:text-slate-400 transition hover:bg-sky-50 dark:hover:bg-sky-950/40 hover:text-slate-950 dark:hover:text-slate-100"
                aria-label="Close report dialog"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 px-5 py-5">
              <label className="block">
                <span className="text-xs font-black uppercase tracking-wide text-slate-600 dark:text-slate-400">
                  Report month
                </span>
                <select
                  value={selectedReportMonth}
                  onChange={(event) => setSelectedReportMonth(event.target.value)}
                  className="forge-command-input mt-2 h-11 w-full px-3 text-sm font-semibold"
                >
                  {collectionMonthOptions.map((monthValue) => (
                    <option key={monthValue} value={monthValue}>
                      {formatMonthLabel(monthValue)}
                    </option>
                  ))}
                </select>
              </label>

              <div className="forge-panel-muted px-4 py-3">
                <div className="text-sm font-black text-slate-950 dark:text-slate-100">
                  {reportRows.length} collected {reportRows.length === 1 ? 'part' : 'parts'}
                </div>
                <div className="mt-1 text-xs font-medium text-slate-600 dark:text-slate-400">
                  Each collected part or plate is exported as an individual project row.
                </div>
              </div>

              {reportError && (
                <div className="rounded-md border border-rose-300 dark:border-rose-800 bg-rose-100 dark:bg-rose-950/55 px-4 py-3 text-sm font-bold text-rose-900 dark:text-rose-200">
                  {reportError}
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-slate-200 dark:border-slate-700 px-5 py-4 sm:flex-row sm:justify-end">
              <Button type="button" variant="ghost" onClick={() => setReportModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                className="gap-2"
                disabled={reportRows.length === 0 || reportExporting}
                onClick={handleReportDownload}
                loading={reportExporting}
                loadingText="Preparing Report…"
              >
                <Download size={16} />
                Download Excel
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const SkeletonBar = ({ className = '' }: { className?: string }) => (
  <div className={`forge-skeleton rounded ${className}`} />
);

const ProjectsListSkeleton = () => (
  <>
    {Array.from({ length: 6 }).map((_, index) => (
      <Card
        key={index}
        className="border-slate-300 dark:border-slate-700 bg-white dark:bg-[var(--forge-panel)] px-4 py-3"
      >
        <div className="flex items-center gap-3">
          <SkeletonBar className="h-7 w-14 shrink-0 bg-slate-300 dark:bg-slate-600" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <SkeletonBar className="h-4 w-36" />
              <SkeletonBar className="h-3 w-24" />
              <SkeletonBar className="h-3 w-20" />
            </div>
          </div>
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <SkeletonBar className="h-7 w-24 rounded-full" />
            <SkeletonBar className="h-7 w-20 rounded-full" />
          </div>
          <SkeletonBar className="h-4 w-4 shrink-0" />
        </div>
      </Card>
    ))}
  </>
);

const ProjectListRow = memo(
  ({
    project,
    onOpen,
  }: {
    project: ReturnType<typeof useProjects>['projects'][number];
    onOpen: (projectId: string) => void;
  }) => (
    <Card
      data-project-id={project.id}
      className="group cursor-pointer px-4 py-3 transition hover:border-[color:var(--forge-gold-border)] hover:shadow-md"
      onClick={() => onOpen(project.id)}
    >
      <div className="flex items-center gap-3">
        <div className="forge-stamp min-w-[56px] px-2 py-1 text-center text-xs font-black">
          #{project.priorityNumber}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="truncate text-sm font-black text-slate-950 dark:text-slate-100">
              {project.studentName || 'Unnamed Project'}
            </h3>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {project.studentNumber || 'No student number'}
            </span>
            {project.course && (
              <span className="truncate text-xs font-semibold text-slate-500 dark:text-slate-400">
                {project.course}
              </span>
            )}
            {project.lecturer && (
              <span className="truncate text-xs font-semibold text-slate-500 dark:text-slate-400">
                {project.lecturer}
              </span>
            )}
          </div>
        </div>

        <div className="hidden min-w-0 items-center gap-2 md:flex">
          <StateBadge state={project.state} />
          {project.printLabel?.trim() && (
            <span className="forge-badge forge-badge-green px-2.5 py-1 text-[11px]">
              {project.printLabel.trim()}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 md:hidden">
          <StateBadge state={project.state} />
        </div>

        <ArrowRight
          size={17}
          className="shrink-0 text-slate-400 dark:text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-slate-800"
        />
      </div>

      {project.printLabel?.trim() && (
        <div className="mt-2 md:hidden">
          <span className="forge-badge forge-badge-green px-2.5 py-1 text-[11px]">
            {project.printLabel.trim()}
          </span>
        </div>
      )}
    </Card>
  ),
);
