import { SESSION_COOKIE_NAME } from '@server/app/auth/auth.constants';
import { Language, Resolution, UserRole } from '@server/app/user/user.types';
import * as userUtils from '@server/app/user/user.utils';
import { db } from '@server/db';
import { configurationTable, usersTable } from '@server/db/schema';
import { configureApp } from '@server/test-utils/config';
import { createTestUserWithSession } from '@server/test-utils/users';
import { onErrorHandler } from '@server/utils/errors';
import { testClient } from 'hono/testing';
import type { MockInstance } from 'vitest';

import { ncoreService } from '../../ncore/index';
import { torboxService } from '../../torbox/index';
import { configRoutes } from '../config.routes';
import { deleteOldTorrentsScheduler } from '../config.schedule';

describe('Config Routes', () => {
  const client = testClient(configRoutes.onError(onErrorHandler));

  describe('GET /config/is-configured', () => {
    it('should return isConfigured as false when no configuration exists', async () => {
      const response = await client.api.config['is-configured'].$get();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ isConfigured: false });
    });

    it('should return isConfigured as true when configuration exists', async () => {
      // Insert a configuration into the database
      configureApp();

      const response = await client.api.config['is-configured'].$get();
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toEqual({ isConfigured: true });
    });

    it('should allow unauthenticated access', async () => {
      const responseWithoutAuth = await client.api.config['is-configured'].$get();
      expect(responseWithoutAuth.status).toBe(200);
    });

    it('should allow access to authenticated users', async () => {
      configureApp();
      const { token } = await createTestUserWithSession();

      const responseWithAuth = await client.api.config['is-configured'].$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );
      expect(responseWithAuth.status).toBe(200);
    });
  });

  describe('GET /config', () => {
    it('should return 401 for unauthenticated users', async () => {
      const response = await client.api.config.$get();
      expect(response.status).toBe(401);
    });

    it('should return configuration for authenticated users', async () => {
      const testConfig = configureApp();
      const { token } = await createTestUserWithSession();

      const response = await client.api.config.$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );
      expect(response.status).toBe(200);

      const body = await response.json();
      const { torboxApiKey: _torboxApiKey, ...publicTestConfig } = testConfig;
      expect(body).toEqual(expect.objectContaining(publicTestConfig));
      expect(body).toHaveProperty('remoteUrl');
    });
  });

  describe('GET /config/issues', () => {
    let isNcoreAccessibleSpy: MockInstance<() => Promise<boolean>>;
    beforeEach(() => {
      isNcoreAccessibleSpy = vi.spyOn(ncoreService, 'isNcoreAccessible');
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should report no issues when nCore is accessible', async () => {
      isNcoreAccessibleSpy.mockResolvedValueOnce(true);
      const { token } = await createTestUserWithSession();
      const response = await client.api.config.issues.$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );
      expect(response.status).toBe(200);

      const body = await response.json();
      expect(body).toEqual({ isNcoreOk: true, isTorboxOk: null });
    });

    it('should report an issue when nCore is not accessible', async () => {
      isNcoreAccessibleSpy.mockResolvedValueOnce(false);

      const { token } = await createTestUserWithSession();
      const response = await client.api.config.issues.$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );
      expect(response.status).toBe(200);

      const body = await response.json();
      expect(body).toEqual({
        isNcoreOk: false,
        isTorboxOk: null,
      });
    });
  });

  describe('POST /config', () => {
    it('should allow unauthenticated users to configure the app', async () => {
      const scheduleSpy = vi.spyOn(deleteOldTorrentsScheduler, 'schedule');
      const adminUsername = 'adminUser';
      const adminPassword = 'testpassword';

      const response = await client.api.config.$post({
        json: {
          admin: {
            username: adminUsername,
            password: adminPassword,
            preferredLanguage: Language.EN,
            preferredResolutions: [Resolution.R720P, Resolution.R1080P],
          },
          localIp: '192.168.1.15',
          remoteUrl: '',
          deleteAfterHitnrun: {
            enabled: true,
            cron: '0 0 * * *',
          },
          downloadTarget: 'local',
          torboxApiKey: '',
        },
      });

      expect(response.status).toBe(201);
      expect(scheduleSpy).toHaveBeenCalled();
      expect(await response.json()).toEqual({ message: 'Setup completed successfully.' });
      const adminUser = await userUtils.getUserByCredentials({
        username: adminUsername,
        password: adminPassword,
      });
      expect(adminUser).not.toBeNull();
      expect(adminUser?.role).toBe(UserRole.ADMIN);
      expect(adminUser?.preferredLanguage).toBe(Language.EN);
      expect(adminUser?.preferredResolutions).toEqual([
        Resolution.R720P,
        Resolution.R1080P,
      ]);

      const configs = db.select().from(configurationTable).all();
      expect(configs.length).toBe(1);
      expect(configs[0]).toEqual({
        id: 1,
        remoteUrl: null,
        localIp: '192.168.1.15',
        deleteAfterHitnrun: true,
        deleteAfterHitnrunCron: '0 0 * * *',
        downloadTarget: 'local',
        torboxApiKey: null,
      });
    });

    it('should return 400 if configuration already exists', async () => {
      configureApp();

      const adminUsername = 'adminUser';
      const adminPassword = 'testpassword';
      const response = await client.api.config.$post({
        json: {
          admin: {
            username: adminUsername,
            password: adminPassword,
            preferredLanguage: Language.EN,
            preferredResolutions: [Resolution.R720P, Resolution.R1080P],
          },
          localIp: '192.168.1.15',
          remoteUrl: 'https://example.com/addon',
          deleteAfterHitnrun: {
            enabled: true,
            cron: '0 0 * * *',
          },
          downloadTarget: 'local',
          torboxApiKey: '',
        },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toEqual('Config already exists.');
      expect(db.select().from(configurationTable).all().length).toBe(1);
      expect(db.select().from(usersTable).all().length).toBe(0);
    });

    it('should return 400 if admin username is already taken', async () => {
      const { user } = await createTestUserWithSession();
      const response = await client.api.config.$post({
        json: {
          admin: {
            username: user.username,
            password: 'anotherpassword',
            preferredLanguage: Language.EN,
            preferredResolutions: [Resolution.R720P, Resolution.R1080P],
          },
          localIp: '192.168.1.15',
          remoteUrl: 'https://example.com/addon',
          deleteAfterHitnrun: {
            enabled: true,
            cron: '0 0 * * *',
          },
          downloadTarget: 'local',
          torboxApiKey: '',
        },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toEqual('Username is already taken.');
      expect(db.select().from(configurationTable).all().length).toBe(0);
    });

    it('should not save the configuration if the user creation fails', async () => {
      vi.spyOn(userUtils, 'createUserRequestToInsertStatement').mockImplementationOnce(
        () => {
          throw new Error('User creation failed');
        },
      );

      const response = await client.api.config.$post({
        json: {
          admin: {
            username: 'adminUser',
            password: 'testpassword',
            preferredLanguage: Language.EN,
            preferredResolutions: [Resolution.R720P, Resolution.R1080P],
          },
          localIp: '192.168.1.15',
          remoteUrl: 'https://example.com/addon',
          deleteAfterHitnrun: {
            enabled: true,
            cron: '0 0 * * *',
          },
          downloadTarget: 'local',
          torboxApiKey: '',
        },
      });

      expect(response.status).toBe(500);
      expect(await response.text()).toEqual(
        'Failed to save configuration or create admin user',
      );
      expect(db.select().from(configurationTable).all().length).toBe(0);
      expect(db.select().from(usersTable).all().length).toBe(0);
    });
  });

  describe('PUT /config', () => {
    it('should allow admin users to update the configuration', async () => {
      const scheduleSpy = vi.spyOn(deleteOldTorrentsScheduler, 'schedule');
      configureApp({
        remoteUrl: undefined,
        localIp: '192.168.1.15',
        deleteAfterHitnrun: false,
        deleteAfterHitnrunCron: '',
      });
      const { token } = await createTestUserWithSession({
        role: UserRole.ADMIN,
      });

      const response = await client.api.config.$put(
        {
          json: {
            localIp: '192.168.1.11',
            remoteUrl: 'http://example.com/addon',
            deleteAfterHitnrun: {
              enabled: true,
              cron: '30 2 * * *',
            },
            downloadTarget: 'local',
            torboxApiKey: '',
          },
        },
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        id: 1,
        remoteUrl: 'http://example.com/addon',
        localIp: '192.168.1.11',
        localUrl: 'https://192-168-1-11.local-ip.medicmobile.org:3443',
        deleteAfterHitnrun: true,
        deleteAfterHitnrunCron: '30 2 * * *',
        downloadTarget: 'local',
        hasTorboxApiKey: false,
      });
      expect(scheduleSpy).toHaveBeenCalled();

      const configs = db.select().from(configurationTable).all();
      expect(configs.length).toBe(1);
    });
  });
  describe('TorBox settings', () => {
    let validateKeySpy: MockInstance<(apiKey: string) => Promise<boolean>>;
    beforeEach(() => {
      validateKeySpy = vi.spyOn(torboxService, 'validateKey');
    });

    const baseUpdate = {
      localIp: '192.168.1.11',
      remoteUrl: '',
      deleteAfterHitnrun: { enabled: false, cron: '0 2 * * *' },
    };

    async function adminHeaders() {
      const { token } = await createTestUserWithSession({ role: UserRole.ADMIN });
      return { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } };
    }

    function getStoredConfig() {
      return db.select().from(configurationTable).get();
    }

    it('GET /config never returns torboxApiKey', async () => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: 'SECRET' });
      const { token } = await createTestUserWithSession();

      const response = await client.api.config.$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );
      const body = await response.json();

      expect(body).not.toHaveProperty('torboxApiKey');
      expect(body).toEqual(
        expect.objectContaining({ downloadTarget: 'torbox', hasTorboxApiKey: true }),
      );
      expect(JSON.stringify(body)).not.toContain('SECRET');
    });

    it('PUT saves torbox target with valid key', async () => {
      configureApp();
      validateKeySpy.mockResolvedValueOnce(true);

      const response = await client.api.config.$put(
        { json: { ...baseUpdate, downloadTarget: 'torbox', torboxApiKey: 'K1' } },
        await adminHeaders(),
      );

      expect(response.status).toBe(200);
      expect(JSON.stringify(await response.json())).not.toContain('K1');
      expect(getStoredConfig()).toEqual(
        expect.objectContaining({ downloadTarget: 'torbox', torboxApiKey: 'K1' }),
      );
      expect(validateKeySpy).toHaveBeenCalledWith('K1');
    });

    it('keeps existing key when update omits it', async () => {
      configureApp({ torboxApiKey: 'K1' });
      validateKeySpy.mockResolvedValueOnce(true);

      const response = await client.api.config.$put(
        { json: { ...baseUpdate, downloadTarget: 'torbox', torboxApiKey: '' } },
        await adminHeaders(),
      );

      expect(response.status).toBe(200);
      expect(getStoredConfig()?.torboxApiKey).toBe('K1');
      expect(validateKeySpy).toHaveBeenCalledWith('K1');
    });

    it('rejects torbox target without any key', async () => {
      configureApp();

      const response = await client.api.config.$put(
        { json: { ...baseUpdate, downloadTarget: 'torbox', torboxApiKey: '' } },
        await adminHeaders(),
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toBe('TorBox API key is required.');
      expect(getStoredConfig()?.downloadTarget).toBe('local');
    });

    it('rejects invalid key', async () => {
      configureApp();
      validateKeySpy.mockResolvedValueOnce(false);

      const response = await client.api.config.$put(
        { json: { ...baseUpdate, downloadTarget: 'torbox', torboxApiKey: 'BAD' } },
        await adminHeaders(),
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toBe('Invalid TorBox API key.');
      expect(getStoredConfig()).toEqual(
        expect.objectContaining({ downloadTarget: 'local', torboxApiKey: null }),
      );
    });

    it('returns 502 when TorBox cannot verify the key', async () => {
      configureApp();
      const { AppError } = await import('@server/utils/errors');
      validateKeySpy.mockRejectedValueOnce(
        new AppError('Could not reach TorBox to verify the API key.', {
          statusCode: 502,
        }),
      );

      const response = await client.api.config.$put(
        { json: { ...baseUpdate, downloadTarget: 'torbox', torboxApiKey: 'K1' } },
        await adminHeaders(),
      );

      expect(response.status).toBe(502);
      expect(await response.text()).toBe('Could not reach TorBox to verify the API key.');
      expect(getStoredConfig()?.downloadTarget).toBe('local');
    });

    it('does not validate the key in local mode', async () => {
      configureApp();

      const response = await client.api.config.$put(
        { json: { ...baseUpdate, downloadTarget: 'local', torboxApiKey: '' } },
        await adminHeaders(),
      );

      expect(response.status).toBe(200);
      expect(validateKeySpy).not.toHaveBeenCalled();
    });

    it('POST setup with torbox target validates key', async () => {
      validateKeySpy.mockResolvedValueOnce(false);

      const response = await client.api.config.$post({
        json: {
          ...baseUpdate,
          downloadTarget: 'torbox',
          torboxApiKey: 'BAD',
          admin: {
            username: 'adminUser',
            password: 'testpassword',
            preferredLanguage: Language.EN,
            preferredResolutions: [Resolution.R1080P],
          },
        },
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe('Invalid TorBox API key.');
      expect(db.select().from(configurationTable).all().length).toBe(0);
    });

    it('POST setup with torbox target saves key', async () => {
      validateKeySpy.mockResolvedValueOnce(true);

      const response = await client.api.config.$post({
        json: {
          ...baseUpdate,
          downloadTarget: 'torbox',
          torboxApiKey: 'K1',
          admin: {
            username: 'adminUser',
            password: 'testpassword',
            preferredLanguage: Language.EN,
            preferredResolutions: [Resolution.R1080P],
          },
        },
      });

      expect(response.status).toBe(201);
      expect(getStoredConfig()).toEqual(
        expect.objectContaining({ downloadTarget: 'torbox', torboxApiKey: 'K1' }),
      );
    });

    it('issues reports isTorboxOk null in local mode', async () => {
      configureApp();
      vi.spyOn(ncoreService, 'isNcoreAccessible').mockResolvedValueOnce(true);
      const { token } = await createTestUserWithSession();

      const response = await client.api.config.issues.$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );

      expect(await response.json()).toEqual({ isNcoreOk: true, isTorboxOk: null });
      expect(validateKeySpy).not.toHaveBeenCalled();
    });

    it('issues reports isTorboxOk false when validateKey throws', async () => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: 'K1' });
      vi.spyOn(ncoreService, 'isNcoreAccessible').mockResolvedValueOnce(true);
      validateKeySpy.mockRejectedValueOnce(new Error('down'));
      const { token } = await createTestUserWithSession();

      const response = await client.api.config.issues.$get(
        {},
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` } },
      );

      expect(await response.json()).toEqual({ isNcoreOk: true, isTorboxOk: false });
    });
  });
});
