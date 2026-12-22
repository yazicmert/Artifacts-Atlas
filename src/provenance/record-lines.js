/**
 * The lines of a session record (JSONL), one at a time. A record is never held as one text: Node
 * cannot hold a text over about 512 MB, and a session worked on for weeks can grow past that.
 *
 * A line longer than `maxLine` is given as its first `maxLine + 1` bytes, so the caller sees by
 * its length that it was cut and nothing larger is ever kept.
 */
import fs from 'node:fs';
import { isCompressedRollout, readRolloutBytes } from './codex-rollout.js';

const CHUNK_BYTES = 1024 * 1024;

/**
 * @param {string} filePath a regular file; a link gives nothing. One that cannot be opened gives
 *   nothing either, or throws when `strict`, so the scan can name it
 * @returns {Generator<Buffer>} each line without its line end, valid until the next one is asked for
 */
export function* recordLines(filePath, { maxLine = 64 * 1024 * 1024, strict = false } = {}) {
  if (isCompressedRollout(filePath)) {
    const bytes = readRolloutBytes(filePath);
    if (!bytes && strict) throw new Error('RECORD_NOT_READABLE');
    for (let start = 0; bytes && start < bytes.length; ) {
      const nl = bytes.indexOf(10, start);
      const end = nl < 0 ? bytes.length : nl;
      yield bytes.subarray(start, Math.min(end, start + maxLine + 1));
      start = end + 1;
    }
    return;
  }
  let fd;
  try {
    if (!fs.lstatSync(filePath).isFile()) throw new Error('RECORD_NOT_A_FILE');
    fd = fs.openSync(filePath, 'r');
  } catch (err) {
    if (strict) throw err;
    return;
  }
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
    // The start of a line whose end is in a later piece
    let parts = [];
    let held = 0;
    const hold = (piece) => {
      const kept = piece.subarray(0, Math.max(0, maxLine + 1 - held));
      if (!kept.length) return;
      parts.push(Buffer.from(kept));
      held += kept.length;
    };
    for (let position = 0; ; ) {
      const read = fs.readSync(fd, chunk, 0, CHUNK_BYTES, position);
      if (read === 0) break;
      position += read;
      const piece = chunk.subarray(0, read);
      let start = 0;
      let nl;
      while ((nl = piece.indexOf(10, start)) >= 0) {
        if (held) {
          hold(piece.subarray(start, nl));
          const line = Buffer.concat(parts, held);
          parts = [];
          held = 0;
          yield line;
        } else yield piece.subarray(start, Math.min(nl, start + maxLine + 1));
        start = nl + 1;
      }
      if (start < read) hold(piece.subarray(start));
    }
    if (held) yield Buffer.concat(parts, held);
  } finally {
    fs.closeSync(fd);
  }
}
