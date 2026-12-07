import { AppError } from '@server/utils/errors';

import type { Logger } from './logger';

export function logAppError(logger: Logger, error: Error) {
  if (error instanceof AppError) {
    logger.error(error.message, { stack: error.stack });
  }
}
