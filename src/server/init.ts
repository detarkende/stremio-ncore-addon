import { loadEnv } from './env';
loadEnv(process.env);

const { logger } = await import('./logger');
const { torrentStore } = await import('./app/torrent');
const { createDbInstance } = await import('./db/client');

logger.debug('Initializing database...');
createDbInstance();

logger.debug('Loading existing torrents from database...');
await torrentStore.loadExistingTorrents();
logger.debug('Initialization complete.');

logger.debug('Setting up unnecessary torrents cleanup schedule...');
const { getConfig } = await import('./app/config/config.utils');
const { deleteOldTorrentsScheduler } = await import('./app/config/config.schedule');
const config = getConfig();
deleteOldTorrentsScheduler.schedule(
  config,
  torrentStore.deleteUnnecessaryTorrents.bind(torrentStore),
);
logger.debug('Unnecessary torrents cleanup schedule set up.');
