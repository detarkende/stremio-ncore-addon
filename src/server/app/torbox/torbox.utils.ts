import { posix } from 'node:path';

import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';

import type { TorboxFile } from './torbox.types';

export function findTorboxFile(
  files: TorboxFile[],
  filePath: string,
  size?: number,
): TorboxFile | null {
  const exactMatch = files.find((file) => file.name === filePath);
  if (exactMatch) {
    return exactMatch;
  }
  const nestedMatch = files.find((file) => file.name.endsWith(`/${filePath}`));
  if (nestedMatch) {
    return nestedMatch;
  }
  const baseName = posix.basename(filePath);
  return (
    files.find(
      (file) => file.shortName === baseName && (size === undefined || file.size === size),
    ) ?? null
  );
}

export function getClientIp(c: Context): string | undefined {
  const forwardedFor = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwardedFor) {
    return forwardedFor;
  }
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}
