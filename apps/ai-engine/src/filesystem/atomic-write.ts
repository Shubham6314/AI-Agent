import { rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Write via a sibling temp file then rename into place.
 * On Windows, rename cannot overwrite — unlink then rename as fallback.
 */
export async function atomicReplaceFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tempPath = path.join(dir, `.${base}.${process.pid}.${Date.now()}.tmp`);

  await writeFile(tempPath, content, 'utf8');
  try {
    try {
      await rename(tempPath, targetPath);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' && process.platform !== 'win32') {
        throw error;
      }
      await unlink(targetPath);
      await rename(tempPath, targetPath);
    }
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }
}
