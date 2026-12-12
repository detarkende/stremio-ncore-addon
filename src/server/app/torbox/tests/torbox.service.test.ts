import { fetchMock } from '@server/test-utils/fetch-mock';
import { FormData } from 'undici';

import { TorboxService } from '../torbox.service';

describe('TorboxService', () => {
  const service = new TorboxService();
  const apiKey = 'KEY';

  function getRequest(callIndex = 0) {
    const [url, init] = fetchMock.mock.calls[callIndex];
    return { url: String(url), init: init as RequestInit };
  }

  describe('getTorrent', () => {
    it('sends bearer auth header', async () => {
      fetchMock.mockResolvedValueOnce(Response.json({ success: true, data: null }));

      await service.getTorrent(apiKey, 1);

      const { url, init } = getRequest();
      expect(url).toBe(
        'https://api.torbox.app/v1/api/torrents/mylist?id=1&bypass_cache=true',
      );
      expect(init.headers).toEqual(
        expect.objectContaining({ Authorization: 'Bearer KEY' }),
      );
    });

    it('maps mylist response', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          data: {
            id: 7,
            hash: 'ABC',
            name: 'n',
            download_finished: true,
            progress: 1,
            download_state: 'uploading',
            files: [{ id: 0, name: 'n/a.mkv', short_name: 'a.mkv', size: 10 }],
          },
        }),
      );

      const torrent = await service.getTorrent(apiKey, 7);

      expect(torrent).toEqual({
        id: 7,
        hash: 'abc',
        name: 'n',
        downloadFinished: true,
        progress: 1,
        downloadState: 'uploading',
        files: [{ id: 0, name: 'n/a.mkv', shortName: 'a.mkv', size: 10 }],
      });
    });

    it('returns null when torrent is missing', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: true, error: 'ITEM_NOT_FOUND', data: null },
          { status: 404 },
        ),
      );

      expect(await service.getTorrent(apiKey, 1)).toBeNull();
    });

    it('throws on TorBox server errors instead of reporting the torrent missing', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'DATABASE_ERROR', data: null },
          { status: 500 },
        ),
      );

      await expect(service.getTorrent(apiKey, 1)).rejects.toThrow('DATABASE_ERROR');
    });

    it('throws when rate limited', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'RATE_LIMIT_EXCEEDED', data: null },
          { status: 429 },
        ),
      );

      await expect(service.getTorrent(apiKey, 1)).rejects.toThrow('RATE_LIMIT_EXCEEDED');
    });
  });

  describe('findTorrentByHash', () => {
    it('matches hash case-insensitively', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          data: [
            { id: 1, hash: 'other', name: 'o', files: [] },
            { id: 2, hash: 'ABCDEF', name: 'm', files: [] },
          ],
        }),
      );

      const torrent = await service.findTorrentByHash(apiKey, 'abcdef');

      expect(torrent?.id).toBe(2);
      expect(getRequest().url).toBe(
        'https://api.torbox.app/v1/api/torrents/mylist?bypass_cache=true',
      );
    });
  });

  describe('createTorrent', () => {
    it('posts multipart with seed=2 and allow_zip=false', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, data: { torrent_id: 5, hash: 'ABC' } }),
      );

      const result = await service.createTorrent(apiKey, {
        torrentBuffer: Buffer.from('torrent'),
        name: 'The.Movie',
      });

      expect(result).toEqual({ torrentId: 5, hash: 'abc' });
      const { url, init } = getRequest();
      expect(url).toBe('https://api.torbox.app/v1/api/torrents/createtorrent');
      expect(init.method).toBe('POST');
      const body = init.body as unknown as FormData;
      expect(body).toBeInstanceOf(FormData);
      expect(body.get('seed')).toBe('2');
      expect(body.get('allow_zip')).toBe('false');
      expect(body.get('name')).toBe('The.Movie');
      expect(body.get('file')).toBeInstanceOf(Blob);
    });

    it('throws with TorBox error detail on failure', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'ACTIVE_LIMIT', detail: 'Too many active downloads.' },
          { status: 400 },
        ),
      );

      await expect(
        service.createTorrent(apiKey, { torrentBuffer: Buffer.from('t'), name: 'n' }),
      ).rejects.toThrow('Too many active downloads.');
    });
  });

  describe('checkCached', () => {
    it('chunks by 100 and returns lowercase set', async () => {
      fetchMock
        .mockResolvedValueOnce(Response.json({ success: true, data: [{ hash: 'AA' }] }))
        .mockResolvedValueOnce(Response.json({ success: true, data: null }));
      const hashes = Array.from({ length: 150 }, (_, i) => `hash${i}`);

      const cached = await service.checkCached(apiKey, hashes);

      expect(cached).toEqual(new Set(['aa']));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstUrl = new URL(getRequest(0).url);
      expect(firstUrl.pathname).toBe('/v1/api/torrents/checkcached');
      expect(firstUrl.searchParams.get('format')).toBe('list');
      expect(firstUrl.searchParams.get('hash')?.split(',')).toHaveLength(100);
    });

    it('makes no request for empty input', async () => {
      expect(await service.checkCached(apiKey, [])).toEqual(new Set());
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('validateKey', () => {
    it('returns true for a valid key', async () => {
      fetchMock.mockResolvedValueOnce(Response.json({ success: true, data: {} }));

      expect(await service.validateKey(apiKey)).toBe(true);
      expect(getRequest().url).toBe('https://api.torbox.app/v1/api/user/me');
    });

    it('returns false on 401', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({ success: false, error: 'BAD_TOKEN' }, { status: 401 }),
      );

      expect(await service.validateKey(apiKey)).toBe(false);
    });

    it('throws when TorBox cannot verify the key right now', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'AUTH_UNAVAILABLE', data: null },
          { status: 503 },
        ),
      );

      await expect(service.validateKey(apiKey)).rejects.toThrow(
        'Could not reach TorBox to verify the API key.',
      );
    });

    it('returns false for BAD_TOKEN', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'BAD_TOKEN', data: null },
          { status: 401 },
        ),
      );

      expect(await service.validateKey(apiKey)).toBe(false);
    });

    it('throws on network errors', async () => {
      fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(service.validateKey(apiKey)).rejects.toThrow();
    });
  });

  describe('getFinishedHashes', () => {
    it('returns finished torrent hashes in lowercase', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({
          success: true,
          data: [
            { id: 1, hash: 'AAA', name: 'a', download_finished: true, files: [] },
            { id: 2, hash: 'BBB', name: 'b', download_finished: false, files: null },
          ],
        }),
      );

      expect(await service.getFinishedHashes(apiKey)).toEqual(new Set(['aaa']));
      expect(new URL(getRequest().url).pathname).toBe('/v1/api/torrents/mylist');
    });

    it('returns an empty set when the account has no torrents', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: true, error: 'ITEM_NOT_FOUND', data: null },
          { status: 404 },
        ),
      );

      expect(await service.getFinishedHashes(apiKey)).toEqual(new Set());
    });
  });

  describe('timeouts', () => {
    it('aborts slow TorBox requests', async () => {
      const slowService = new TorboxService({ timeoutMs: 20 });
      fetchMock.mockImplementationOnce(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
          }),
      );

      await expect(slowService.checkCached(apiKey, ['aa'])).rejects.toThrow(
        'TorBox request failed',
      );
    });
  });

  describe('getDownloadLink', () => {
    it('returns CDN url', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json({ success: true, data: 'https://cdn.torbox.app/file' }),
      );

      const link = await service.getDownloadLink(apiKey, {
        torrentId: 5,
        fileId: 3,
        userIp: '1.2.3.4',
      });

      expect(link).toBe('https://cdn.torbox.app/file');
      const url = new URL(getRequest().url);
      expect(url.pathname).toBe('/v1/api/torrents/requestdl');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        token: 'KEY',
        torrent_id: '5',
        file_id: '3',
        user_ip: '1.2.3.4',
      });
    });

    it('error messages never contain the key', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, error: 'NOT_FOUND', detail: 'nope' },
          { status: 404 },
        ),
      );

      const error = await service
        .getDownloadLink(apiKey, { torrentId: 5, fileId: 3 })
        .catch((e: Error) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain('KEY');
    });
  });
});
