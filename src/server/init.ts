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
