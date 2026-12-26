import { execFile } from 'node:child_process';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  LocalFileGroup,
  LocalProjectFile,
  ProjectFilesResponse,
  SupportedFileKind,
  WorkflowFolderKey,
} from '@study-centre/contracts/helper';
import type { HelperConfig } from '../config/store.js';
import { isPathWithinRoot } from './folders.js';
import { OpaqueRegistry } from '../shared/registry.js';

const execFileAsync = promisify(execFile);
const MAX_RECURSION_DEPTH = 25;
const MAX_SUPPORTED_FILES = 10_000;
const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules', '__macosx', 'cache', 'caches', 'temp', 'tmp']);
const TEMPORARY_FILE = /(^~\$|\.tmp$|\.temp$|\.part$|\.bak$|\.swp$)/i;

export const classifySupportedFile = (
  filename: string,
): { kind: SupportedFileKind; group: LocalFileGroup; importEligible: boolean } | null => {
  const lower = filename.toLocaleLowerCase();
  if (lower.endsWith('.gcode.3mf')) return { kind: 'gcode.3mf', group: 'print_ready', importEligible: true };
  if (lower.endsWith('.gcode')) return { kind: 'gcode', group: 'print_ready', importEligible: false };
  if (lower.endsWith('.ufp')) return { kind: 'ufp', group: 'print_ready', importEligible: true };
  if (lower.endsWith('.stl')) return { kind: 'stl', group: 'model', importEligible: false };
  if (lower.endsWith('.3mf')) return { kind: '3mf', group: 'model', importEligible: false };
  if (lower.endsWith('.step')) return { kind: 'step', group: 'model', importEligible: false };
  if (lower.endsWith('.stp')) return { kind: 'stp', group: 'model', importEligible: false };
  if (lower.endsWith('.obj')) return { kind: 'obj', group: 'model', importEligible: false };
  return null;
};

const readHiddenSystemPaths = async (rootPath: string): Promise<Set<string>> => {
  if (process.platform !== 'win32') return new Set();
  try {
    const { stdout } = await execFileAsync('attrib.exe', ['/S', '/D', path.join(rootPath, '*')], {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    const hidden = new Set<string>();
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/^([A-Z ]{5,})\s+(.+)$/i);
      if (!match || (!match[1].includes('H') && !match[1].includes('S'))) continue;
      hidden.add(path.resolve(match[2]).toLocaleLowerCase());
    }
    return hidden;
  } catch {
    return new Set();
  }
};

type ScannedCandidate = {
  entryPath: string;
  ancestorDirs: string[];
  canonicalFile: string;
  size: number;
  modifiedMs: number;
  modifiedAt: string;
  classification: NonNullable<ReturnType<typeof classifySupportedFile>>;
};

export const scanProjectFiles = async (args: {
  rootPath: string;
  projectKey: string;
  projectFolder: {
    absolutePath: string;
    folderName: string;
    relativePath: string;
    workflowFolder: WorkflowFolderKey;
  };
  config: HelperConfig;
  registry: OpaqueRegistry;
}): Promise<ProjectFilesResponse> => {
  const [canonicalRoot, canonicalProject] = await Promise.all([
    realpath(args.rootPath),
    realpath(args.projectFolder.absolutePath),
  ]);
  if (!isPathWithinRoot(canonicalRoot, canonicalProject))
    throw new Error('Project folder is outside the configured root.');

  // Run Windows hidden/system attribute check concurrently with directory traversal.
  const hiddenPromise = readHiddenSystemPaths(canonicalProject);
  const candidates: ScannedCandidate[] = [];
  let truncated = false;

  const visit = async (directoryPath: string, depth: number, ancestorDirs: string[]): Promise<void> => {
    if (depth > MAX_RECURSION_DEPTH || candidates.length >= MAX_SUPPORTED_FILES) {
      truncated = true;
      return;
    }
    const entries = await readdir(directoryPath, { withFileTypes: true }).catch(() => null);
    if (!entries) return;

    const subdirs: Array<{ entryPath: string; resolvedLower: string }> = [];
    const fileChecks: Promise<void>[] = [];

    for (const entry of entries) {
      if (candidates.length >= MAX_SUPPORTED_FILES) {
        truncated = true;
        break;
      }
      if (entry.name.startsWith('.') || TEMPORARY_FILE.test(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const entryPath = path.join(directoryPath, entry.name);

      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name.toLocaleLowerCase())) {
          subdirs.push({ entryPath, resolvedLower: path.resolve(entryPath).toLocaleLowerCase() });
        }
        continue;
      }

      const classification = classifySupportedFile(entry.name);
      if (!classification) continue;

      fileChecks.push(
        (async () => {
          const entryStats = await lstat(entryPath).catch(() => null);
          if (!entryStats || entryStats.isSymbolicLink() || !entryStats.isFile()) return;
          const canonicalFile = await realpath(entryPath).catch(() => null);
          if (!canonicalFile || !isPathWithinRoot(canonicalProject, canonicalFile)) return;
          if (candidates.length >= MAX_SUPPORTED_FILES) {
            truncated = true;
            return;
          }
          candidates.push({
            entryPath,
            ancestorDirs,
            canonicalFile,
            size: entryStats.size,
            modifiedMs: entryStats.mtimeMs,
            modifiedAt: entryStats.mtime.toISOString(),
            classification,
          });
        })(),
      );
    }

    await Promise.all([
      Promise.all(fileChecks),
      Promise.all(
        subdirs.map((subdir) => visit(subdir.entryPath, depth + 1, [...ancestorDirs, subdir.resolvedLower])),
      ),
    ]);
  };

  const [hiddenSystemPaths] = await Promise.all([hiddenPromise, visit(canonicalProject, 0, [])]);

  const files: LocalProjectFile[] = [];
  for (const candidate of candidates) {
    if (
      hiddenSystemPaths.size > 0 &&
      (hiddenSystemPaths.has(path.resolve(candidate.entryPath).toLocaleLowerCase()) ||
        candidate.ancestorDirs.some((dir) => hiddenSystemPaths.has(dir)))
    ) {
      continue;
    }
    const relativePath = path.relative(canonicalProject, candidate.canonicalFile);
    const fileId = args.registry.registerFile(args.config.identifierSecret, {
      absolutePath: candidate.canonicalFile,
      projectKey: args.projectKey,
      relativePath,
      size: candidate.size,
      modifiedMs: candidate.modifiedMs,
    });
    files.push({
      fileId,
      filename: path.basename(candidate.canonicalFile),
      relativePath,
      relativeDirectory: path.dirname(relativePath) === '.' ? '' : path.dirname(relativePath),
      size: candidate.size,
      modifiedAt: candidate.modifiedAt,
      ...candidate.classification,
    });
  }

  files.sort(
    (left, right) =>
      left.group.localeCompare(right.group) || left.relativePath.localeCompare(right.relativePath),
  );
  return {
    folderName: args.projectFolder.folderName,
    relativePath: args.projectFolder.relativePath,
    totalFiles: files.length,
    counts: {
      model: files.filter((file) => file.group === 'model').length,
      print_ready: files.filter((file) => file.group === 'print_ready').length,
    },
    truncated,
    files,
  };
};
