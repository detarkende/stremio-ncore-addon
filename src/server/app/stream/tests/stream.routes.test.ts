import { db } from '@server/db';
import { torrentsTable, usersTorrentsTable } from '@server/db/schema';
import { configureApp } from '@server/test-utils/config';
import { createTestUser } from '@server/test-utils/users';
import { onErrorHandler } from '@server/utils/errors';
import { testClient } from 'hono/testing';
import type {
  Torrent as WebtorrentTorrent,
  TorrentFile as WebtorrentTorrentFile,
} from 'webtorrent';

import type { NcoreTorrent } from '../../ncore';
import { ncoreService } from '../../ncore';
import { torboxService, torboxStore } from '../../torbox';
import type { TorboxTorrent } from '../../torbox';
import { torrentStore } from '../../torrent';
import * as torrentFileUtils from '../../torrent/torrent-file.utils';
import { StreamType } from '../stream.constants';
import { streamRoutes } from '../stream.routes';

describe('Stream routes', () => {
  const client = testClient(streamRoutes.onError(onErrorHandler));

  const getTorrentsForQuerySpy = vi.spyOn(ncoreService, '_getTorrentsForQuery');
  const getTorrentUrlByNcoreIdSpy = vi.spyOn(ncoreService, 'getTorrentUrlByNcoreId');
  const downloadAndParseTorrentSpy = vi.spyOn(
    torrentFileUtils,
    'downloadAndParseTorrent',
  );

  const torrentInfoHash = 'abcdef1234567890abcdef1234567890abcdef12';
  const torrentFilePath = 'The.Movie.2026/The.Movie.2026.mkv';
  const torrentFileData = {
    name: 'The.Movie.2026',
    infoHash: torrentInfoHash,
    files: [
      {
        name: 'The.Movie.2026.mkv',
        path: torrentFilePath,
        length: 1024,
        offset: 0,
      },
    ],
  };

  function createStreamTorrent() {
    return {
      infoHash: torrentInfoHash,
      name: torrentFileData.name,
      progress: 0,
      length: 1024,
      downloaded: 0,
      path: '/downloads',
      files: [
        {
          name: torrentFileData.files[0].name,
          path: torrentFilePath,
          length: torrentFileData.files[0].length,
          progress: 0,
          stream: () =>
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.close();
              },
            }),
        } as WebtorrentTorrentFile,
      ],
    } satisfies Partial<WebtorrentTorrent> as WebtorrentTorrent;
  }

  function getStreamUrl(token: string): string {
    const query = new URLSearchParams({
      type: StreamType.MOVIE,
      imdbId: 'tt1234567',
      torrentSourceId: '1234567',
      infoHash: torrentInfoHash,
      filePath: torrentFilePath,
    });
    return `/api/auth/${token}/stream?${query}`;
  }

  describe('GET /auth/:token/stream/:type/:imdbId', () => {
    beforeEach(() => {
      configureApp();
    });
    it('should return 401 for invalid token', async () => {
      const response = await client.api.auth[':token'].stream[':type'][':imdbId'].$get({
        param: { type: StreamType.MOVIE, imdbId: 'tt1234567', token: 'invalidToken' },
      });
      expect(response.status).toBe(401);
    });

    it('should return a list of torrents for a valid request', async () => {
      const user = await createTestUser();
      const mockTorrents: NcoreTorrent[] = [
        {
          type: 'movie',
          torrent_id: '1234567',
          release_name: 'The.Movie.2026.1080p.BluRay.x264',
          imdb_id: 'tt1234567',
          download_url: 'https://ncore.cc/torrents/download/1234567',
          size: '1234567890',
          category: 'hd_hun',
          details_url: 'https://ncore.cc/torrents/details/1234567',
          freeleech: true,
          seeders: '100',
          leechers: '10',
          imdb_rating: '8.5',
        },
      ];

      getTorrentsForQuerySpy.mockResolvedValueOnce(mockTorrents);
      downloadAndParseTorrentSpy.mockResolvedValueOnce({
        torrentBuffer: Buffer.from('mock torrent data'),
        torrentFileData: {
          name: 'The.Movie.2026.1080p.BluRay.x264',
          infoHash: 'abcdef1234567890abcdef1234567890abcdef12',
          files: [
            {
              name: 'The.Movie.2026.1080p.BluRay.x264.mkv',
              path: 'The.Movie.2026.1080p.BluRay.x264/The.Movie.2026.1080p.BluRay.x264.mkv',
              length: 1234567890,
              offset: 0,
            },
          ],
        },
      });

      const response = await client.api.auth[':token'].stream[':type'][':imdbId'].$get({
        param: { type: StreamType.MOVIE, imdbId: 'tt1234567', token: user.token },
      });

      expect(response.status).toBe(200);
      const responseBody = await response.json();
      expect(responseBody).toEqual({
        streams: [
          {
            behaviorHints: {
              bingeGroup: 'stremio-ncore-addon/ncore/1234567',
              filename: 'The.Movie.2026.1080p.BluRay.x264.mkv',
              notWebReady: true,
              videoSize: 1234567890,
            },
            description:
              '⭐️ Recommended\n🇭🇺 | HD (1080P) | 1.15 GiB\nThe.Movie.2026.1080p.BluRay.x264.mkv\n⬆️ 100',
            fileIdx: 0,
            infoHash: 'abcdef1234567890abcdef1234567890abcdef12',
            name: 'stremio-ncore-addon',
            url: expect.stringMatching(
              /\/api\/auth\/[A-Za-z0-9]+\/stream\?type=movie&imdbId=tt1234567&torrentSourceId=1234567&infoHash=abcdef1234567890abcdef1234567890abcdef12&filePath=The\.Movie\.2026\.1080p\.BluRay\.x264%2FThe\.Movie\.2026\.1080p\.BluRay\.x264\.mkv$/,
            ),
          },
        ],
      });
    });
  });

  describe('GET /auth/:token/stream/:type/:imdbId in torbox mode', () => {
    const mockTorrent: NcoreTorrent = {
      type: 'movie',
      torrent_id: '1234567',
      release_name: 'The.Movie.2026.1080p.BluRay.x264',
      imdb_id: 'tt1234567',
      download_url: 'https://ncore.cc/torrents/download/1234567',
      size: '1024',
      category: 'hd_hun',
      details_url: 'https://ncore.cc/torrents/details/1234567',
      freeleech: true,
      seeders: '100',
      leechers: '10',
      imdb_rating: '8.5',
    };

    async function listStreams() {
      const user = await createTestUser();
      getTorrentsForQuerySpy.mockResolvedValueOnce([mockTorrent]);
      downloadAndParseTorrentSpy.mockResolvedValueOnce({
        torrentBuffer: Buffer.from('mock torrent data'),
        torrentFileData,
      });
      const response = await client.api.auth[':token'].stream[':type'][':imdbId'].$get({
        param: { type: StreamType.MOVIE, imdbId: 'tt1234567', token: user.token },
      });
      expect(response.status).toBe(200);
      return (await response.json()) as {
        streams: { infoHash?: string; description: string; url: string }[];
      };
    }

    it('labels cached streams in torbox mode', async () => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: 'K' });
      const checkCachedSpy = vi
        .spyOn(torboxService, 'checkCached')
        .mockResolvedValueOnce(new Set([torrentInfoHash]));

      const { streams } = await listStreams();

      expect(streams).toHaveLength(1);
      expect(streams[0].infoHash).toBeUndefined();
      expect(streams[0].description).toContain('⚡ TorBox');
      expect(streams[0].url).not.toContain('K&');
      expect(checkCachedSpy).toHaveBeenCalledExactlyOnceWith('K', [torrentInfoHash]);
    });

    it('labels torrents already finished in the TorBox account', async () => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: 'K' });
      vi.spyOn(torboxService, 'checkCached').mockResolvedValueOnce(new Set());
      vi.spyOn(torboxService, 'getFinishedHashes').mockResolvedValueOnce(
        new Set([torrentInfoHash]),
      );

      const { streams } = await listStreams();

      expect(streams[0].description).toContain('⚡ TorBox');
    });

    it('still uses the TorBox cache when the account lookup fails', async () => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: 'K' });
      vi.spyOn(torboxService, 'checkCached').mockResolvedValueOnce(
        new Set([torrentInfoHash]),
      );
      vi.spyOn(torboxService, 'getFinishedHashes').mockRejectedValueOnce(
        new Error('down'),
      );

      const { streams } = await listStreams();

      expect(streams[0].description).toContain('⚡ TorBox');
    });

    it('still lists streams when checkCached fails', async () => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: 'K' });
      vi.spyOn(torboxService, 'checkCached').mockRejectedValueOnce(new Error('down'));
      const { logger } = await import('@server/logger');

      const { streams } = await listStreams();

      expect(streams).toHaveLength(1);
      expect(streams[0].description).toContain('⏳ Downloads on TorBox first');
      expect(logger.warn).toHaveBeenCalled();
    });

    it('local mode unchanged', async () => {
      configureApp();
      const checkCachedSpy = vi.spyOn(torboxService, 'checkCached');

      const { streams } = await listStreams();

      expect(streams[0].infoHash).toBe(torrentInfoHash);
      expect(checkCachedSpy).not.toHaveBeenCalled();
    });
  });

  describe('HEAD and GET /auth/:token/stream in torbox mode', () => {
    const apiKey = 'TORBOX-SECRET-KEY';

    function createTorboxTorrent(overrides: Partial<TorboxTorrent> = {}): TorboxTorrent {
      return {
        id: 42,
        hash: torrentInfoHash,
        name: torrentFileData.name,
        downloadFinished: true,
        progress: 1,
        downloadState: 'uploading',
        files: [
          { id: 3, name: torrentFilePath, shortName: 'The.Movie.2026.mkv', size: 1024 },
        ],
        ...overrides,
      };
    }

    beforeEach(() => {
      configureApp({ downloadTarget: 'torbox', torboxApiKey: apiKey });
      getTorrentUrlByNcoreIdSpy.mockResolvedValue('https://ncore.test/torrent');
      downloadAndParseTorrentSpy.mockResolvedValue({
        torrentBuffer: Buffer.from('mock torrent data'),
        torrentFileData,
      });
    });

    it('redirects to TorBox CDN when download finished', async () => {
      const user = await createTestUser();
      vi.spyOn(torboxStore, 'ensureTorrent').mockResolvedValue(createTorboxTorrent());
      const getDownloadLinkSpy = vi
        .spyOn(torboxService, 'getDownloadLink')
        .mockResolvedValue('https://cdn.torbox/x');
      const addTorrentSpy = vi.spyOn(torrentStore, 'addTorrent');

      const response = await streamRoutes.request(getStreamUrl(user.token));

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('https://cdn.torbox/x');
      expect(getDownloadLinkSpy).toHaveBeenCalledWith(
        apiKey,
        expect.objectContaining({ torrentId: 42, fileId: 3 }),
      );
      expect(addTorrentSpy).not.toHaveBeenCalled();
    });

    it('redirects to placeholder while downloading', async () => {
      const user = await createTestUser();
      vi.spyOn(torboxStore, 'ensureTorrent').mockResolvedValue(
        createTorboxTorrent({ downloadFinished: false, progress: 0.3, files: [] }),
      );
      const getDownloadLinkSpy = vi.spyOn(torboxService, 'getDownloadLink');

      const response = await streamRoutes.request(getStreamUrl(user.token));

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toMatch(/\/torbox-downloading\.mp4$/);
      expect(getDownloadLinkSpy).not.toHaveBeenCalled();
    });

    it('returns 502 when the TorBox download failed', async () => {
      const user = await createTestUser();
      vi.spyOn(torboxStore, 'ensureTorrent').mockResolvedValue(
        createTorboxTorrent({
          downloadFinished: false,
          downloadState: 'failed (no seeds)',
          files: [],
        }),
      );

      const response = await streamRoutes.request(getStreamUrl(user.token));

      expect(response.status).toBe(502);
      expect(await response.text()).toContain('failed (no seeds)');
    });

    it('returns 404 when no TorBox file matches', async () => {
      const user = await createTestUser();
      vi.spyOn(torboxStore, 'ensureTorrent').mockResolvedValue(
        createTorboxTorrent({
          files: [{ id: 9, name: 'Other/other.mkv', shortName: 'other.mkv', size: 5 }],
        }),
      );

      const response = await streamRoutes.request(getStreamUrl(user.token));

      expect(response.status).toBe(404);
    });

    it('records the user view in torbox mode', async () => {
      const user = await createTestUser();
      vi.spyOn(torboxStore, 'ensureTorrent').mockResolvedValue(createTorboxTorrent());
      vi.spyOn(torboxService, 'getDownloadLink').mockResolvedValue(
        'https://cdn.torbox/x',
      );

      await streamRoutes.request(getStreamUrl(user.token));

      const views = db.select().from(usersTorrentsTable).all();
      expect(views).toEqual([
        expect.objectContaining({ userId: user.id, torrentInfoHash: torrentInfoHash }),
      ]);
    });

    it('never exposes the key', async () => {
      const user = await createTestUser();
      vi.spyOn(torboxStore, 'ensureTorrent').mockResolvedValue(
        createTorboxTorrent({ downloadFinished: false }),
      );

      const response = await streamRoutes.request(getStreamUrl(user.token));

      expect(response.headers.get('location')).not.toContain(apiKey);
      expect(await response.text()).not.toContain(apiKey);
    });

    it('HEAD does not upload to TorBox', async () => {
      const user = await createTestUser();
      const ensureTorrentSpy = vi.spyOn(torboxStore, 'ensureTorrent');
      vi.spyOn(torrentStore, 'getTorrent').mockResolvedValue(null);

      const response = await streamRoutes.request(getStreamUrl(user.token), {
        method: 'HEAD',
      });

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Length')).toBe('1024');
      expect(ensureTorrentSpy).not.toHaveBeenCalled();
    });
  });

  describe('HEAD and GET /auth/:token/stream', () => {
    beforeEach(() => {
      configureApp();
      getTorrentUrlByNcoreIdSpy.mockResolvedValue('https://ncore.test/torrent');
      downloadAndParseTorrentSpy.mockResolvedValue({
        torrentBuffer: Buffer.from('mock torrent data'),
        torrentFileData,
      });
    });

    it('does not add a torrent on HEAD, then adds it once on GET', async () => {
      const user = await createTestUser();
      vi.spyOn(torrentStore, 'getTorrent').mockResolvedValue(null);
      vi.spyOn(torrentStore['torrentClient'], 'addTorrent').mockResolvedValue(
        createStreamTorrent(),
      );

      const headResponse = await streamRoutes.request(getStreamUrl(user.token), {
        method: 'HEAD',
      });

      expect(headResponse.status).toBe(200);
      expect(headResponse.headers.get('Content-Length')).toBe('1024');
      expect(torrentStore['torrentClient'].addTorrent).not.toHaveBeenCalled();

      const getResponse = await streamRoutes.request(getStreamUrl(user.token), {
        method: 'GET',
      });

      expect(getResponse.status).toBe(206);
      expect(torrentStore['torrentClient'].addTorrent).toHaveBeenCalledTimes(1);
    });

    it('initializes a torrent only once for concurrent GET requests', async () => {
      const user = await createTestUser();
      vi.spyOn(torrentStore, 'getTorrent').mockResolvedValue(null);
      vi.spyOn(torrentStore['torrentClient'], 'addTorrent').mockResolvedValue(
        createStreamTorrent(),
      );

      const [firstResponse, secondResponse] = await Promise.all([
        streamRoutes.request(getStreamUrl(user.token)),
        streamRoutes.request(getStreamUrl(user.token)),
      ]);

      expect(firstResponse.status).toBe(206);
      expect(secondResponse.status).toBe(206);
      expect(getTorrentUrlByNcoreIdSpy).toHaveBeenCalledTimes(1);
      expect(downloadAndParseTorrentSpy).toHaveBeenCalledTimes(1);
      expect(torrentStore['torrentClient'].addTorrent).toHaveBeenCalledTimes(1);
      expect(db.select().from(torrentsTable).all()).toHaveLength(1);
    });
  });
});
