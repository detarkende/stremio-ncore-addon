import { HttpStatusCode } from '@server/types/http';
import { HTTPException } from 'hono/http-exception';
import { parse as parseRange, combineRanges } from 'range-parser';

/**
 * Parses the Range header from a request and returns the start and end byte positions.
 * @throws {HTTPException} If the range header is malformed or unsatisfiable.
 */
export const parseRangeHeader = (
  rangeHeader: string | undefined,
  fileSize: number,
): { start: number; end: number } => {
  if (!rangeHeader) {
    rangeHeader = 'bytes=0-';
  }
  const { code, ranges } = parseRange(fileSize, rangeHeader);
  if (code & 1) {
    throwRangeError('Malformed range header', fileSize);
  }
  if (ranges.length === 0) {
    if (code === 2 || code === 3) {
      throwRangeError('Unsatisfiable range header', fileSize);
    }
    throwRangeError('No valid ranges found in range header', fileSize);
  }

  const { start, end } = combineRanges(ranges)[0];

  return { start, end };
};

function throwRangeError(message: string, fileSize: number): never {
  const res = new Response(message, {
    status: HttpStatusCode.RANGE_NOT_SATISFIABLE,
    headers: {
      'Content-Range': `bytes */${fileSize}`,
    },
  });
  throw new HTTPException(HttpStatusCode.RANGE_NOT_SATISFIABLE, { res });
}
