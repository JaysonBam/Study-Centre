import { appendFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_LOG_FILES = 5;

type PendingLogEntry = {
  line: string;
  bytes: number;
  resolve: () => void;
  reject: (error: unknown) => void;
};

export class RotatingLogger {
  readonly directory: string;
  private readonly activePath: string;
  private initialized = false;
  private currentBytes: number | null = null;
  private pending: PendingLogEntry[] = [];
  private flushing = false;

  constructor(appDataDirectory: string) {
    this.directory = path.join(appDataDirectory, 'HexForgeFileHelper', 'logs');
    this.activePath = path.join(this.directory, 'helper.log');
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await mkdir(this.directory, { recursive: true });
    this.initialized = true;
  }

  async info(event: string, details: Record<string, unknown> = {}): Promise<void> {
    await this.write('INFO', event, details);
  }

  async error(event: string, details: Record<string, unknown> = {}): Promise<void> {
    await this.write('ERROR', event, details);
  }

  private write(level: string, event: string, details: Record<string, unknown>): Promise<void> {
    const safeDetails = Object.fromEntries(
      Object.entries(details).filter(
        ([key]) =>
          !['root', 'path', 'contents', 'authorization', 'token', 'credential'].includes(key.toLowerCase()),
      ),
    );
    const line = `${JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...safeDetails })}\n`;
    const bytes = Buffer.byteLength(line, 'utf8');
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ line, bytes, resolve, reject });
      if (!this.flushing) {
        this.flushing = true;
        queueMicrotask(() => {
          void this.flushLoop();
        });
      }
    });
  }

  private async flushLoop(): Promise<void> {
    try {
      while (this.pending.length > 0) {
        const batch = this.pending.splice(0, this.pending.length);
        try {
          await this.writeBatch(batch);
          for (const entry of batch) entry.resolve();
        } catch (error) {
          for (const entry of batch) entry.reject(error);
        }
      }
    } finally {
      this.flushing = false;
      if (this.pending.length > 0) {
        this.flushing = true;
        queueMicrotask(() => {
          void this.flushLoop();
        });
      }
    }
  }

  private async writeBatch(batch: PendingLogEntry[]): Promise<void> {
    if (!this.initialized) await this.initialize();
    if (this.currentBytes === null) {
      this.currentBytes = await stat(this.activePath)
        .then((info) => info.size)
        .catch(() => 0);
    }
    if (this.currentBytes >= MAX_LOG_BYTES) {
      await this.rotateIfNeeded();
    }
    const payload = batch.map((entry) => entry.line).join('');
    const totalBytes = batch.reduce((sum, entry) => sum + entry.bytes, 0);
    try {
      await appendFile(this.activePath, payload, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      this.initialized = false;
      this.currentBytes = 0;
      await this.initialize();
      await appendFile(this.activePath, payload, 'utf8');
    }
    this.currentBytes += totalBytes;
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      const size = (await stat(this.activePath)).size;
      if (size < MAX_LOG_BYTES) {
        this.currentBytes = size;
        return;
      }
    } catch {
      this.currentBytes = 0;
      return;
    }

    for (let index = MAX_LOG_FILES - 1; index >= 1; index -= 1) {
      const source = index === 1 ? this.activePath : path.join(this.directory, `helper.${index - 1}.log`);
      const destination = path.join(this.directory, `helper.${index}.log`);
      try {
        if (index === MAX_LOG_FILES - 1) await unlink(destination).catch(() => undefined);
        await rename(source, destination);
      } catch {
        // Missing older log files are expected.
      }
    }
    this.currentBytes = 0;

    const entries = await readdir(this.directory).catch(() => []);
    await Promise.all(
      entries
        .filter((entry) => /^helper\.\d+\.log$/.test(entry))
        .slice(MAX_LOG_FILES - 1)
        .map((entry) => unlink(path.join(this.directory, entry)).catch(() => undefined)),
    );
  }
}
