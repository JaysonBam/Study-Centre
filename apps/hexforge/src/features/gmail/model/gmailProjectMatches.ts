import type { GmailThreadListItem } from '@/api/gmail/types';
import type { GmailInboxProject } from '@/api/gmailRecords';
import { extractProjectSuggestions } from './gmailParsing';

const dayMs = 24 * 60 * 60 * 1000;
// Compare calendar days in South Africa, including emails near midnight.
const localDay = (value: string) => Math.floor((Date.parse(value) + 2 * 60 * 60 * 1000) / dayMs);
const emailKey = (value: string) => value.trim().toLowerCase();
const nameKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

type IndexedProject = {
  project: GmailInboxProject;
  number: string;
  email: string;
  name: string;
};

type ProjectDayIndex = {
  length: number;
  buckets: Map<number, IndexedProject[]>;
};

const projectIndexCache = new WeakMap<readonly GmailInboxProject[], ProjectDayIndex>();

const getProjectDayBuckets = (projects: readonly GmailInboxProject[]) => {
  const cached = projectIndexCache.get(projects);
  if (cached && cached.length === projects.length) return cached.buckets;

  const buckets = new Map<number, IndexedProject[]>();
  for (const project of projects) {
    if (!project.id || project.gmailThreadId) continue;
    const day = localDay(project.createdAt);
    if (!Number.isFinite(day)) continue;
    const entry: IndexedProject = {
      project,
      number: project.studentNumber.trim().replace(/^u/i, ''),
      email: emailKey(project.email || ''),
      name: nameKey(project.studentName),
    };
    const bucket = buckets.get(day);
    if (bucket) bucket.push(entry);
    else buckets.set(day, [entry]);
  }
  projectIndexCache.set(projects, { length: projects.length, buckets });
  return buckets;
};

export const suggestedGmailProject = (
  item: GmailThreadListItem,
  projects: readonly GmailInboxProject[],
): GmailInboxProject | null => {
  const accountEmail = emailKey(item.snapshot.accountEmail);
  let emailDay = Infinity;
  for (const message of item.snapshot.messages) {
    if (
      message.direction !== 'incoming' ||
      !message.senderEmail.trim() ||
      emailKey(message.senderEmail) === accountEmail
    )
      continue;
    const day = localDay(message.messageDate);
    if (Number.isFinite(day) && day < emailDay) emailDay = day;
  }
  if (!Number.isFinite(emailDay)) return null;
  // Do not let an existing project's name influence the identity we are matching.
  const identity = extractProjectSuggestions(item.snapshot, []);
  if (identity.studentNumberCandidates.length > 1) return null;
  const contact = emailKey(identity.email);
  const name = nameKey(identity.studentName);
  const hasFullName = name.includes(' ');
  const buckets = getProjectDayBuckets(projects);
  let best: GmailInboxProject[] = [];
  let bestScore = 0;
  for (let day = emailDay - 1; day <= emailDay + 1; day += 1) {
    const entries = buckets.get(day);
    if (!entries) continue;
    for (const entry of entries) {
      const { project, number } = entry;
      if (project.gmailThreadId) continue;
      // A conflicting student number is stronger evidence than a matching name/email.
      if (identity.studentNumber && number && identity.studentNumber !== number) continue;
      const score =
        identity.studentNumber && identity.studentNumber === number
          ? 3
          : contact && contact === entry.email
            ? 2
            : hasFullName && name === entry.name
              ? 1
              : 0;
      if (score > bestScore) {
        best = [project];
        bestScore = score;
      } else if (score && score === bestScore) best.push(project);
    }
  }
  // Ambiguous matches stay manual; never guess between repeat projects.
  return best.length === 1 ? best[0] : null;
};
