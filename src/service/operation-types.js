/** Tool calls that name one file they looked at or changed, as the scan recorded them. */
import { WRITE_OPERATION_TYPES } from '../models/entities.js';

export const CHANGE_OPERATION_TYPES = new Set([...WRITE_OPERATION_TYPES, 'LIKELY_WRITE', 'LIKELY_EDIT']);
export const FILE_OPERATION_TYPES = new Set([...CHANGE_OPERATION_TYPES, 'READ']);
