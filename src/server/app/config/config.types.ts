import type { configurationTable } from '@server/db/schema';

export type Configuration = typeof configurationTable.$inferSelect;
export type ConfigurationResponse = Omit<Configuration, 'torboxApiKey'> & {
  localUrl: string;
  hasTorboxApiKey: boolean;
};
