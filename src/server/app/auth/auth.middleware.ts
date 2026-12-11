import { UserRole } from '@server/app/user/user.types';
import { HttpStatusCode } from '@server/types/http';
import type { User } from '@server/types/user';
import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';

import { getUserByToken } from '../user/user.utils';
import { SESSION_COOKIE_NAME } from './auth.constants';
import type { Session } from './auth.types';
import { validateSessionToken } from './auth.utils';

type CookieAuthEnv = {
  Variables: {
    user: User;
    session: Session;
  };
};

export function useCookieAuth(
  allow: 'anyUser' | 'adminOnly' | 'adminOrSelfOnly' = 'anyUser',
): MiddlewareHandler<CookieAuthEnv, '/:userId'> {
  return createMiddleware<CookieAuthEnv, '/:userId'>(async (c, next) => {
    const cookie = getCookie(c, SESSION_COOKIE_NAME);
    if (!cookie) {
      // We don't throw an HTTPException because we don't want to log this as an error.
      // This is a common and expected scenario when a user is not authenticated.
      return c.text('Unauthorized', HttpStatusCode.UNAUTHORIZED);
    }
    const { session, user } = await validateSessionToken(cookie);

    if (!session || !user) {
      // We don't throw an HTTPException because we don't want to log this as an error.
      // This is a common and expected scenario when a user is not authenticated.
      return c.text('Unauthorized', HttpStatusCode.UNAUTHORIZED);
    }
    const isAllowed =
      allow === 'anyUser' ||
      (allow === 'adminOnly' && user?.role === UserRole.ADMIN) ||
      (allow === 'adminOrSelfOnly' &&
        (user.role === UserRole.ADMIN || user.id === Number(c.req.param('userId'))));

    if (!isAllowed) {
      throw new HTTPException(HttpStatusCode.FORBIDDEN);
    }

    c.set('user', user);
    c.set('session', session);
    return next();
  });
}

type UrlTokenAuthEnv = {
  Variables: {
    user: User;
  };
};

export const useUrlTokenAuth = ({ adminOnly } = { adminOnly: false }) =>
  createMiddleware<UrlTokenAuthEnv, '/:token'>(async (c, next) => {
    const { token } = c.req.param();
    const user = await getUserByToken(token);
    if (!user) {
      throw new HTTPException(HttpStatusCode.UNAUTHORIZED);
    }
    if (adminOnly && user.role !== UserRole.ADMIN) {
      throw new HTTPException(HttpStatusCode.FORBIDDEN);
    }
    c.set('user', user);
    return next();
  });
