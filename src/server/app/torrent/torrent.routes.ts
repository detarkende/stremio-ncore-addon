import { Hono } from 'hono';

import { useCookieAuth } from '../auth';
import { torrentStore } from './torrent.store';

export const torrentRoutes = new Hono()
  .basePath('/api')
  .get('/torrents', useCookieAuth('adminOnly'), async (c) => {
    const torrents = await torrentStore.getStoreStats();
    return c.json(torrents);
  })
  .get('/torrents/unnecessary', useCookieAuth('adminOnly'), async (c) => {
    const unnecessaryTorrents = await torrentStore.getUnnecessaryTorrents();
    return c.json(unnecessaryTorrents);
  })
  .delete('/torrents/unnecessary', useCookieAuth('adminOnly'), async (c) => {
    const results = await torrentStore.deleteUnnecessaryTorrents();
    const response = {
      deleted: results.deleted,
      failed: results.failed.map(({ torrent, error }) => ({
        torrent,
        error: { message: error.message },
      })),
    };
    return c.json(response);
  })
  .delete('/torrents/:infoHash', useCookieAuth('adminOnly'), async (c) => {
    const { infoHash } = c.req.param();
    await torrentStore.deleteTorrent(infoHash);
    return c.json({ message: 'Successfully deleted torrent.' });
  });
