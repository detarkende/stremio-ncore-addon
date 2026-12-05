import process from 'node:process';

import { deleteOldTorrentsScheduler } from './app/config/config.schedule';
import { torrentStore } from './app/torrent';
import { closeDbInstance } from './db/client';
import { logger } from './logger';

type ShutdownServer = {
  close: (callback: (error?: Error) => void) => void;
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
};

const shutdownTimeoutMs = 10_000;
const shutdownSignalReasons: Partial<Record<NodeJS.Signals, string>> = {
  SIGINT: 'interrupt from the terminal',
  SIGTERM: 'termination requested by the operating system or process manager',
  SIGHUP: 'terminal session ended or parent process requested hangup',
  SIGQUIT: 'quit requested by the terminal',
};

function closeServer(server: ShutdownServer, serverName: string) {
  return new Promise<void>((resolve, reject) => {
    logger.debug(`Closing ${serverName} server listener...`);
    server.closeIdleConnections?.();
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      logger.debug(`${serverName} server listener closed.`);
      resolve();
    });
  });
}

async function destroyBackgroundWork() {
  const errors: unknown[] = [];

  try {
    logger.debug('Stopping scheduled background work...');
    deleteOldTorrentsScheduler.destroy();
    logger.debug('Scheduled background work stopped.');
  } catch (error: unknown) {
    errors.push(error);
    logger.error('Failed to stop scheduled background work.', error);
  }

  try {
    logger.debug('Stopping torrent client...');
    await torrentStore.destroy();
    logger.debug('Torrent client stopped.');
  } catch (error: unknown) {
    errors.push(error);
    logger.error('Failed to stop torrent client.', error);
  }

  try {
    logger.debug('Closing database connection...');
    closeDbInstance();
    logger.debug('Database connection closed.');
  } catch (error: unknown) {
    errors.push(error);
    logger.error('Failed to close database connection.', error);
  }

  return errors;
}

async function gracefulShutdown(
  signal: NodeJS.Signals,
  servers: {
    http: ShutdownServer;
    https: ShutdownServer;
  },
) {
  const reason = shutdownSignalReasons[signal] ?? 'shutdown requested';

  logger.debug('Received shutdown signal; beginning graceful shutdown.', {
    signal,
    reason,
  });

  const cleanup = (async () => {
    const errors: unknown[] = [];

    await Promise.all(
      Object.entries(servers).map(async ([key, server]) => {
        const serverName = key.toUpperCase();
        try {
          await closeServer(server, serverName);
        } catch (error) {
          errors.push(error);
          logger.error(`Failed to close ${serverName} server listener.`, error);
        }
      }),
    );
    errors.push(...(await destroyBackgroundWork()));

    return errors;
  })();

  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new Error(`Graceful shutdown timed out after ${shutdownTimeoutMs}ms`));
    }, shutdownTimeoutMs).unref();
  });

  try {
    const cleanupErrors = await Promise.race([cleanup, timeout]);

    if (cleanupErrors.length > 0) {
      logger.fatal(
        `Graceful shutdown finished with ${cleanupErrors.length} cleanup errors; exiting process with failure. Signal: ${signal}`,
      );
      process.exit(1);
    }

    logger.debug(`Graceful shutdown complete. Exiting process. Signal: ${signal}`);
    process.exit(0);
  } catch (error) {
    logger.fatal(
      `Graceful shutdown did not complete cleanly; forcing process exit. Signal: ${signal}`,
      error,
    );

    for (const server of [servers.http, servers.https]) {
      server.closeAllConnections?.();
    }

    process.exit(1);
  }
}

export function registerGracefulShutdown(servers: {
  http: ShutdownServer;
  https: ShutdownServer;
}) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const) {
    process.once(signal, () => {
      void gracefulShutdown(signal, servers);
    });
  }
}
