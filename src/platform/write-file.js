import fs from 'node:fs';

/** Writes a file and asks the disk to have it before going on. */
export function writeFileDurable(filePath, contents, mode) {
  const fd = fs.openSync(filePath, 'w', mode);
  try {
    fs.writeFileSync(fd, contents);
    try {
      fs.fsyncSync(fd);
    } catch {
      // fsync is unsupported on some filesystems; the write itself still succeeded
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Replaces a file whole: written beside it and then renamed, so nobody reads half of it, and a
 * full disk leaves the one before. `sync` asks the disk to have it first, for what must also outlast
 * a power cut.
 */
export function replaceFile(filePath, contents, { sync = false, mode } = {}) {
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    if (sync) writeFileDurable(temporary, contents, mode);
    else fs.writeFileSync(temporary, contents, { mode });
    fs.renameSync(temporary, filePath);
  } catch (err) {
    fs.rmSync(temporary, { force: true });
    throw err;
  }
}
