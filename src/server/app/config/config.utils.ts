import { db } from '@server/db';
import { configurationTable } from '@server/db/schema';
import { env } from '@server/env';
import type { UpdateConfigRequest } from '@server/schemas/config.schema';
import { getLocalIpUrl } from '@server/utils/https';

import { type ConfigurationResponse } from './config.types';

export function getConfig(): ConfigurationResponse | null {
  const config = db.select().from(configurationTable).limit(1).get();
  if (!config) {
    return null;
  }
  const { torboxApiKey, ...publicConfig } = config;
  return {
    ...publicConfig,
    localUrl: getLocalIpUrl(config.localIp, env.HTTPS_PORT),
    hasTorboxApiKey: Boolean(torboxApiKey),
  };
}

/**
 * Server-only: never return this value in a response.
 */
export function getTorboxApiKey(): string | null {
  const config = db
    .select({ torboxApiKey: configurationTable.torboxApiKey })
    .from(configurationTable)
    .limit(1)
    .get();
  return config?.torboxApiKey ?? null;
}

export function configRequestToInsertStatement(
  data: UpdateConfigRequest,
  existingTorboxApiKey: string | null,
): typeof configurationTable.$inferInsert {
  return {
    localIp: data.localIp,
    remoteUrl: data.remoteUrl || null,
    deleteAfterHitnrun: data.deleteAfterHitnrun.enabled,
    deleteAfterHitnrunCron: data.deleteAfterHitnrun.cron,
    downloadTarget: data.downloadTarget,
    torboxApiKey: data.torboxApiKey || existingTorboxApiKey,
  };
}
