import { logger } from '@server/logger';
import { HttpStatusCode } from '@server/types/http';
import { HTTPException } from 'hono/http-exception';
import type { ErrorHandler } from 'hono/types';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class AppError extends Error {
  statusCode: ContentfulStatusCode;
  constructor(
    message: string,
    {
      cause,
      statusCode = HttpStatusCode.INTERNAL_SERVER_ERROR,
    }: {
      cause?: unknown;
      statusCode?: ContentfulStatusCode;
    } = {},
  ) {
    super(message, { cause });
    this.statusCode = statusCode;
  }
}

export const onErrorHandler: ErrorHandler = (error, c) => {
  logger.error(error.message, error);
  if (error instanceof AppError) {
    return c.text(error.message, { status: error.statusCode });
  }
  if (error instanceof HTTPException) {
    return error.getResponse();
  }
  return c.text(error.message, { status: HttpStatusCode.INTERNAL_SERVER_ERROR });
};
