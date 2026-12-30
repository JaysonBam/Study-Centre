import { createWriteStream, type ReadStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { lstat, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AttachmentSaveResult } from '@study-centre/contracts/helper';
import { isPathWithinRoot, sanitizeWindowsComponent } from './folders.js';

const MAX_GMAIL_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const safeFilename = (filename: string): string => {
  const sanitized = sanitizeWindowsComponent(path.basename(filename), 'attachment');
  if (!/\.(stl|3mf|zip)$/i.test(sanitized)) throw new Error('UNSUPPORTED_ATTACHMENT');
  return sanitized;
};

const nextAvailableFilename = async (folderPath: string, filename: string): Promise<string> => {
  const extension = path.extname(filename);
  const base = path.basename(filename, extension);
  for (let index = 2; index <= 999; index += 1) {
    const candidate = `${base} (${index})${extension}`;
    const exists = await lstat(path.join(folderPath, candidate))
      .then(() => true)
      .catch(() => false);
    if (!exists) return candidate;
  }
  throw new Error('ATTACHMENT_NAME_EXHAUSTED');
};

const createByteLimiter = (maxBytes: number) => {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      if (seen > maxBytes) {
        callback(new Error('ATTACHMENT_SIZE_MISMATCH'));
        return;
      }
      callback(null, chunk);
    },
  });
};

export const saveProjectAttachment = async (args: {
  projectFolderPath: string;
  projectFolderName: string;
  filename: string;
  expectedSize: number;
  stream: Readable | ReadStream;
}): Promise<AttachmentSaveResult> => {
  if (
    !Number.isInteger(args.expectedSize) ||
    args.expectedSize < 0 ||
    args.expectedSize > MAX_GMAIL_ATTACHMENT_BYTES
  ) {
    throw new Error('INVALID_ATTACHMENT_SIZE');
  }
  const canonicalFolder = await realpath(args.projectFolderPath);
  const originalFilename = safeFilename(args.filename);
  let destinationFilename = originalFilename;
  let status: AttachmentSaveResult['status'] = 'saved';
  const existing = await lstat(path.join(canonicalFolder, originalFilename)).catch(() => null);
  if (existing && !existing.isSymbolicLink() && existing.isFile() && existing.size === args.expectedSize) {
    args.stream.resume();
    return {
      status: 'skipped',
      filename: originalFilename,
      size: existing.size,
      folderName: args.projectFolderName,
    };
  }
  if (existing) {
    destinationFilename = await nextAvailableFilename(canonicalFolder, originalFilename);
    status = 'renamed';
  }
  const destinationPath = path.join(canonicalFolder, destinationFilename);
  const temporaryPath = path.join(canonicalFolder, `.${randomUUID()}.gmail-part`);
  if (
    !isPathWithinRoot(canonicalFolder, destinationPath) ||
    path.dirname(destinationPath) !== canonicalFolder
  ) {
    throw new Error('ATTACHMENT_OUTSIDE_PROJECT');
  }
  try {
    await pipeline(
      args.stream,
      createByteLimiter(args.expectedSize),
      createWriteStream(temporaryPath, { flags: 'wx' }),
    );
    const written = await stat(temporaryPath);
    if (written.size !== args.expectedSize) throw new Error('ATTACHMENT_SIZE_MISMATCH');
    await rename(temporaryPath, destinationPath);
    return { status, filename: destinationFilename, size: written.size, folderName: args.projectFolderName };
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
};
