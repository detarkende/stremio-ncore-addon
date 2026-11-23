import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import { logger } from '@server/logger';
import mentalistMock from '@server/mocks/torrents/mentalist';
import { fetchMock } from '@server/test-utils/fetch-mock';
import * as undici from 'undici';

import { fetchTorrent, downloadAndParseTorrent } from '../torrent-file.utils';

describe('Torrent file utils', () => {
  const TORRENT_URL = `http://example.com/test.torrent`;
  const SAMPLE_TORRENT_BUFFER = mentalistMock.torrentBuffer;

  function expectTorrentResponse(response: Awaited<ReturnType<typeof fetchTorrent>>) {
    expect(Object.keys(response)).toEqual(['torrentBuffer']);
    expect(response.torrentBuffer.equals(SAMPLE_TORRENT_BUFFER)).toBe(true);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('fetchTorrent', () => {
    it('should fetch torrent file from URL', async () => {
      fetchMock.mockResolvedValue(new Response(SAMPLE_TORRENT_BUFFER, { status: 200 }));

      const { torrentBuffer } = await fetchTorrent(TORRENT_URL);
      expect(fetchMock).toHaveBeenCalledWith(
        TORRENT_URL,
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          dispatcher: expect.any(Object),
        }),
      );
      expect(torrentBuffer.equals(SAMPLE_TORRENT_BUFFER)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('should handle fetch errors gracefully', async () => {
      fetchMock.mockResolvedValue(new Response('Not found', { status: 404 }));

      await expect(fetchTorrent(TORRENT_URL)).rejects.toThrow(
        `Failed to fetch torrent from URL ${TORRENT_URL}`,
      );
      const loggerErrorMock = vi.mocked(logger.error);
      expect(loggerErrorMock).toHaveBeenCalledTimes(1);
      expect(loggerErrorMock.mock.calls[0]).toMatchInlineSnapshot(`
        [
          "Failed to fetch torrent from URL http://example.com/test.torrent",
          {
            "error": [Error: Failed to fetch torrent from URL http://example.com/test.torrent. Status: 404],
          },
        ]
      `);
    });
  });

  describe('torrent download retries', () => {
    let server: Server;
    let origin: string;
    let statuses: number[];
    let requests: number;
    let requestTimes: number[];
    let retryAfter: string | undefined;

    beforeAll(async () => {
      server = createServer((_request, response) => {
        const status = statuses[Math.min(requests, statuses.length - 1)];
        requests += 1;
        requestTimes.push(Date.now());
        if (retryAfter && status !== 200) {
          response.setHeader('retry-after', retryAfter);
        }
        response.writeHead(status, { 'cache-control': 'public, max-age=60' });
        response.end(status === 200 ? SAMPLE_TORRENT_BUFFER : 'error');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected the test server to have a TCP address');
      }
      origin = `http://127.0.0.1:${address.port}`;
    });

    beforeEach(async () => {
      requests = 0;
      requestTimes = [];
      retryAfter = undefined;
      const actual = await vi.importActual<typeof undici>('undici');
      vi.mocked(undici.fetch).mockImplementation(actual.fetch);
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    });

    it('retries a 503 and caches the successful response', async () => {
      statuses = [503, 200];
      const url = `${origin}/${randomUUID()}`;

      expectTorrentResponse(await fetchTorrent(url));
      expectTorrentResponse(await fetchTorrent(url));
      expect(requests).toBe(2);
    });

    it('stops after two retries and does not cache the failed response', async () => {
      statuses = [503, 503, 503, 200];
      const url = `${origin}/${randomUUID()}`;

      await expect(fetchTorrent(url)).rejects.toMatchObject({
        cause: { cause: { statusCode: 503 } },
      });
      expect(requests).toBe(3);

      expectTorrentResponse(await fetchTorrent(url));
      expect(requests).toBe(4);
    });

    it('waits for the Retry-After delay before retrying', async () => {
      statuses = [503, 200];
      retryAfter = '1';

      expectTorrentResponse(await fetchTorrent(`${origin}/${randomUUID()}`));
      expect(requests).toBe(2);
      expect(requestTimes[1] - requestTimes[0]).toBeGreaterThanOrEqual(1000);
    });

    it('times out rather than retrying before a longer Retry-After delay', async () => {
      statuses = [503, 200];
      retryAfter = '10';
      const start = Date.now();

      await expect(fetchTorrent(`${origin}/${randomUUID()}`)).rejects.toMatchObject({
        cause: { name: 'TimeoutError' },
      });
      expect(Date.now() - start).toBeGreaterThanOrEqual(5000);
      expect(requests).toBe(1);
    }, 8000);

    it('does not retry a 404 response', async () => {
      statuses = [404];

      await expect(fetchTorrent(`${origin}/${randomUUID()}`)).rejects.toThrow();
      expect(requests).toBe(1);
    });
  });

  it('starts the torrent timeout when a queued network request begins', async () => {
    let requests = 0;
    const timeoutMs = 500;
    const server = createServer((_request, response) => {
      requests += 1;
      if (requests > 15) {
        response.writeHead(200, { 'cache-control': 'no-store' });
        response.end(SAMPLE_TORRENT_BUFFER);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing server address');
    const actual = await vi.importActual<typeof undici>('undici');
    vi.mocked(undici.fetch).mockImplementation(actual.fetch);

    try {
      const start = Date.now();
      const results = await Promise.allSettled(
        Array.from({ length: 16 }, () =>
          fetchTorrent(`http://127.0.0.1:${address.port}/${randomUUID()}`, timeoutMs),
        ),
      );
      const elapsed = Date.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(timeoutMs);
      expect(elapsed).toBeLessThan(4000);
      const rejected = results.filter((result) => result.status === 'rejected');
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      expect(rejected).toHaveLength(15);
      for (const { reason } of rejected) {
        expect(reason).toMatchObject({ cause: { name: 'TimeoutError' } });
      }
      expect(fulfilled).toHaveLength(1);
      expectTorrentResponse(fulfilled[0].value);
      expect(requests).toBe(16);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 10_000);

  describe('downloadAndParseTorrent', () => {
    it('should download and parse torrent file from URL', async () => {
      fetchMock.mockResolvedValue(new Response(SAMPLE_TORRENT_BUFFER, { status: 200 }));

      const { torrentBuffer, torrentFileData } =
        await downloadAndParseTorrent(TORRENT_URL);

      expect(torrentBuffer.equals(SAMPLE_TORRENT_BUFFER)).toBe(true);
      expect(torrentFileData).toEqual({
        infoHash: 'd5a72a1c05562d114adbc518e522d92826d53294',
        name: 'The.Mentalist.S01-S07.COMPLETE.1080p.AMZN.WEB-DL.DDP5.1.H.264.HUN.ENG-pcroland',
        files: expect.any(Array),
      });
      expect(torrentFileData.files).toHaveLength(151);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
