/**
 * A file's address as apps write it into their records (`file:///Users/me/a%20b.md`), as a path.
 */
import { fileURLToPath } from 'node:url';

/** Any other text is returned as it is; an address that is not well formed, without its `file://`. */
export function pathOfAddress(value) {
  if (!value.startsWith('file://')) return value;
  // Handles drive letters and encoded characters ("file:///c%3A/Users/me")
  for (const read of [fileURLToPath, (address) => decodeURIComponent(address.slice(7))]) {
    try {
      return read(value);
    } catch {
      // A name with a bare "%", or a host this system does not know
    }
  }
  return value.slice(7);
}
