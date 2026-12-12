import { zValidator } from '@hono/zod-validator';
import { logger } from '@server/logger';
import { HttpStatusCode } from '@server/types/http';
import { AppError } from '@server/utils/errors';
import { parseRangeHeader } from '@server/utils/parse-range-header';
import { getCurrentRequestUrl } from '@server/utils/url';
import { Hono } from 'hono';
import { getMimeType } from 'hono/utils/mime';

import { useUrlTokenAuth } from '../auth/auth.middleware';
import { useIsConfigured } from '../config/config.middleware';
import { getTorboxApiKey } from '../config/config.utils';
import { ncoreService } from '../ncore/index';
import { torboxService } from '../torbox/index';
import { type TorrentDetails, type ParsedTorrentFileDetails } from '../torrent/index';
import { getOrAddTorrent, getTorrentFileSizes } from '../torrent/torrent.utils';
import {
  listStreamsParamsSchema,
  playStreamParamsSchema,
  type CinemetaResponse,
} from './stream.schema';
import { convertTorrentToStream, getCinemetaData, orderTorrents } from './stream.utils';

function throwFileNotFound({
  infoHash,
  torrentName,
  filePath,
}: {
  infoHash: string;
  torrentName: string;
  filePath: string;
}): never {
  throw new AppError(
    `Could not find requested file "${filePath}" in torrent "${torrentName}" (${infoHash})`,
    { statusCode: HttpStatusCode.NOT_FOUND },
  );
}

export const streamRoutes = new Hono()
  .basePath('/api')
  .get(
    '/auth/:token/stream/:type/:imdbId',
    useUrlTokenAuth(),
    useIsConfigured(),
    zValidator('param', listStreamsParamsSchema),
    async (c) => {
      const { token } = c.req.param();
      const { type, imdbId: imdbIdWithEpisodeDetails } = c.req.valid('param');
      const [imdbId, season, episode] = imdbIdWithEpisodeDetails.split(':');

      let torrentDetails: TorrentDetails[] = await ncoreService.getTorrentsByImdbId({
        type,
        imdbId,
      });
      torrentDetails = torrentDetails.filter(
        (torrent) => torrent.getSearchedFile({ type, season, episode }) !== null,
      );
      if (torrentDetails.length === 0) {
        let cinemetaData: CinemetaResponse | null = null;
        try {
          cinemetaData = await getCinemetaData(type, imdbId);
        } catch (error) {
          logger.warn('Failed to fetch metadata from Cinemeta', { error });
        }
        if (cinemetaData) {
          try {
            const torrentsByTitle = await ncoreService.getTorrentsByTitle({
              type,
              title: cinemetaData.meta.name,
            });
            torrentDetails = torrentsByTitle.filter(
              (torrent) => torrent.getSearchedFile({ type, season, episode }) !== null,
            );
          } catch (error) {
            logger.warn('Failed to fetch torrents by title', { error });
          }
        }
      }

      torrentDetails = orderTorrents({
        torrents: torrentDetails,
        preferences: c.var.user,
        season,
        episode,
        type,
      });

      const addonUrl = getCurrentRequestUrl(c.req.url, c.var.config);

      const isTorbox = c.var.config.downloadTarget === 'torbox';
      let cachedOnTorbox = new Set<string>();
      if (isTorbox) {
        try {
          cachedOnTorbox = await torboxService.checkCached(
            getTorboxApiKey() ?? '',
            torrentDetails.map((torrent) => torrent.infoHash),
          );
        } catch (error) {
          logger.warn('Failed to check TorBox cache, listing streams as uncached', {
            error,
          });
        }
      }

      const streams = torrentDetails.map((torrent, i) =>
        convertTorrentToStream({
          torrent,
          token,
          file: torrent.getSearchedFile({
            type,
            season,
            episode,
          }) as ParsedTorrentFileDetails,
          isRecommended: i === 0,
          addonUrl,
          preferredLanguage: c.var.user.preferredLanguage,
          imdbId,
          type,
          torbox: isTorbox
            ? { isCached: cachedOnTorbox.has(torrent.infoHash.toLowerCase()) }
            : undefined,
        }),
      );

      return c.json({ streams });
    },
  )
  .get(
    '/auth/:token/stream',
    useIsConfigured(),
    useUrlTokenAuth(),
    zValidator('query', playStreamParamsSchema),
    async (c) => {
      const { type, imdbId, torrentSourceId, infoHash, filePath } = c.req.valid('query');
      if (c.req.method === 'HEAD') {
        const fileSizes = await getTorrentFileSizes({ infoHash, torrentSourceId });
        const fileSize = fileSizes[filePath];
        if (!fileSize) {
          throwFileNotFound({ infoHash, torrentName: 'unknown', filePath });
        }
        return c.body(null, 200, {
          'Content-Length': `${fileSize}`,
          'Content-Type': getMimeType(filePath) || 'application/octet-stream',
        });
      }

      const torrent = await getOrAddTorrent({
        userId: c.var.user.id,
        imdbId,
        type,
        torrentSourceId,
        infoHash,
      });

      const file = torrent.files.find((f) => f.path === filePath);

      if (!file) {
        throwFileNotFound({ infoHash, torrentName: torrent.name, filePath });
      }
      const fileType = getMimeType(file.path) || 'application/octet-stream';

      const range = parseRangeHeader(c.req.header('range'), file.size);
      const stream = file.getStream(range);
      return new Response(stream, {
        status: HttpStatusCode.PARTIAL_CONTENT,
        headers: {
          'Content-Range': `bytes ${range.start}-${range.end}/${file.size}`,
          'Content-Length': `${range.end - range.start + 1}`,
          'Content-Type': fileType,
          'Accept-Ranges': 'bytes',
        },
      });
    },
  );
