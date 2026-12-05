import { zValidator } from '@hono/zod-validator';
import { db } from '@server/db';
import { usersTable } from '@server/db/schema';
import {
  createUserSchema,
  updatePasswordSchema,
  updateUserSchema,
} from '@server/schemas/user.schema';
import { HttpStatusCode } from '@server/types/http';
import { User } from '@server/types/user';
import { AppError } from '@server/utils/errors';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { useCookieAuth } from '../auth';
import { userFromUrlExists } from './user.middleware';
import { UserRole } from './user.types';
import {
  createUserRequestToInsertStatement,
  generateRandomToken,
  hashPassword,
  updateUserRequestToUpdateStatement,
} from './user.utils';

export const userRoutes = new Hono()
  .basePath('/api/users')
  .get('/', useCookieAuth('adminOnly'), (c) => {
    const users = db.select().from(usersTable).all();
    return c.json(users.map((u) => new User(u)));
  })
  .get('/me', useCookieAuth(), (c) => {
    return c.json(c.var.user);
  })
  .post(
    '/',
    useCookieAuth('adminOnly'),
    zValidator('json', createUserSchema),
    async (c) => {
      const userData = c.req.valid('json');
      const existingUser = db
        .select()
        .from(usersTable)
        .where(eq(usersTable.username, userData.username))
        .limit(1)
        .get();
      if (existingUser) {
        return c.json(
          { success: false, message: 'Username is already taken.' },
          HttpStatusCode.BAD_REQUEST,
        );
      }
      try {
        const [createdUser] = await db
          .insert(usersTable)
          .values(createUserRequestToInsertStatement({ user: userData, isAdmin: false }))
          .returning();
        return c.json(new User(createdUser), HttpStatusCode.CREATED);
      } catch (error) {
        throw new AppError('Failed to create user', { cause: error });
      }
    },
  )
  .put(
    '/:userId',
    useCookieAuth('adminOrSelfOnly'),
    zValidator('json', updateUserSchema),
    userFromUrlExists(),
    async (c) => {
      const { userFromUrl } = c.var;
      const userDetails = c.req.valid('json');
      try {
        const [updatedUser] = await db
          .update(usersTable)
          .set(updateUserRequestToUpdateStatement(userDetails))
          .where(eq(usersTable.id, userFromUrl.id))
          .returning();
        return c.json(new User(updatedUser));
      } catch (error) {
        throw new AppError('Failed to update user', { cause: error });
      }
    },
  )
  .put(
    '/:userId/password',
    useCookieAuth('adminOrSelfOnly'),
    zValidator('json', updatePasswordSchema),
    userFromUrlExists(),
    async (c) => {
      const { userFromUrl } = c.var;
      const { password } = c.req.valid('json');
      try {
        await db
          .update(usersTable)
          .set({
            passwordHash: hashPassword(password),
          })
          .where(eq(usersTable.id, userFromUrl.id));
        return c.json({ message: 'Password updated successfully' });
      } catch (error) {
        throw new AppError('Failed to update password', { cause: error });
      }
    },
  )
  .put(
    '/:userId/token',
    useCookieAuth('adminOrSelfOnly'),
    userFromUrlExists(),
    async (c) => {
      const { userFromUrl } = c.var;
      try {
        const newToken = generateRandomToken();
        await db
          .update(usersTable)
          .set({
            token: newToken,
            token_rotated_at: new Date(),
          })
          .where(eq(usersTable.id, userFromUrl.id));
        return c.json({ apiToken: newToken });
      } catch (error) {
        throw new AppError('Failed to rotate user token', { cause: error });
      }
    },
  )
  .delete('/:userId', useCookieAuth('adminOnly'), userFromUrlExists(), async (c) => {
    const { userFromUrl } = c.var;
    try {
      if (userFromUrl.role === UserRole.ADMIN) {
        return c.json(
          {
            message: 'Cannot delete an admin user.',
          },
          { status: HttpStatusCode.BAD_REQUEST },
        );
      }
      await db.delete(usersTable).where(eq(usersTable.id, userFromUrl.id));
      return c.json({ message: 'User deleted successfully' });
    } catch (error) {
      throw new AppError('Failed to delete user', { cause: error });
    }
  });
