import { Language, type Resolution } from '@server/app/user/user.types';
import { fetchMock } from '@server/test-utils/fetch-mock';

import type {
  TorrentDetails,
  ParsedTorrentFileDetails,
} from '../../torrent/torrent.types';
import { StreamType } from '../stream.constants';
import type { CinemetaResponse } from '../stream.schema';
import {
  convertTorrentToStream,
  getCinemetaData,
  getStreamDescription,
  orderTorrents,
} from '../stream.utils';

describe('Stream utils', () => {
  describe('getCinemetaData', () => {
    describe('successful responses', () => {
      it.each([
        {
          type: StreamType.MOVIE,
          response: {
            meta: { type: StreamType.MOVIE, imdb_id: 'tt1234567', name: `Example Movie` },
          } satisfies CinemetaResponse,
        },
        {
          type: StreamType.TV_SHOW,
          response: {
            meta: {
              type: StreamType.TV_SHOW,
              imdb_id: 'tt1234567',
              name: `Example show`,
            },
          } satisfies CinemetaResponse,
        },
      ])('should return valid CinemetaResponse for %type', async ({ type, response }) => {
        fetchMock.mockResolvedValueOnce(Response.json(response));

        const data = await getCinemetaData(type, 'tt1234567');
        expect(data).toEqual(response);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith(
          expect.stringMatching(/\/meta\/(movie|series)\/tt1234567\.json$/),
        );
      });
    });

    it('should throw an error for failed responses', async () => {
      fetchMock.mockResolvedValueOnce(
        new Response('Internal Server Error', { status: 500 }),
      );

      await expect(getCinemetaData(StreamType.MOVIE, 'tt1234567')).rejects.toThrow(
        'Error fetching metadata from Cinemeta',
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('should throw an error for invalid responses', async () => {
      fetchMock.mockResolvedValueOnce(Response.json({ invalid: 'data' }));

      await expect(getCinemetaData(StreamType.MOVIE, 'tt1234567')).rejects.toThrow(
        'Error fetching metadata from Cinemeta',
      );
    });
  });

  describe('getStreamDescription', () => {
    describe.each(Object.values(Language))('displayLanguage is $0', (displayLanguage) => {
      describe.each(Object.values(Language))(
        'torrentLanguage is $0',
        (torrentLanguage) => {
          describe.each([true, false])('isRecommended is %s', (isRecommended) => {
            describe.each([true, false])('isSpeculated is %s', (isSpeculated) => {
              it('should return correct description', () => {
                const description = getStreamDescription({
                  displayLanguage,
                  torrentLanguage,
                  fileName: 'Example.Movie.mkv',
                  fileSize: 1234567890,
                  isRecommended,
                  isSpeculated,
                  resolution: 'HD (720p)',
                  seeders: 150,
                });

                expect(description).toMatchSnapshot();
              });
            });
          });
        },
      );
    });
  });

  describe('orderTorrents', () => {
    it('should prefer matching language and resolution', () => {
      const preferredResolution = 'HD (720p)' as Resolution;
      const file = {
        name: 'movie.mkv',
        path: 'movie.mkv',
        length: 1,
        offset: 0,
      } satisfies ParsedTorrentFileDetails;
      const createTorrent = (language: Language, resolution: Resolution) =>
        ({
          getLanguage: () => language,
          getSearchedFile: () => file,
          getFileResolution: () => resolution,
        }) as unknown as TorrentDetails;
      const preferredTorrent = createTorrent(Language.EN, preferredResolution);
      const otherTorrent = createTorrent(Language.HU, 'SD' as Resolution);

      expect(
        orderTorrents({
          torrents: [otherTorrent, preferredTorrent],
          preferences: {
            preferredLanguage: Language.EN,
            preferredResolutions: [preferredResolution],
          },
          type: StreamType.MOVIE,
          season: '',
          episode: '',
        }),
      ).toEqual([preferredTorrent, otherTorrent]);
    });
  });

  describe('convertTorrentToStream', () => {
    it('should return a stream with playback metadata and URL', () => {
      const file = {
        name: 'Movie.720p.mkv',
        path: 'Movie.720p.mkv',
        length: 1024,
        offset: 0,
      } satisfies ParsedTorrentFileDetails;
      const torrent = {
        infoHash: 'abc123',
        sourceId: 'source-1',
        sourceName: 'ncore',
        files: [file],
        isSpeculated: false,
        getLanguage: () => Language.EN,
        getFileResolution: () => 'HD (720p)' as Resolution,
        displayResolution: (resolution: Resolution) => resolution,
        getSeeders: () => 42,
      };

      const stream = convertTorrentToStream({
        torrent: torrent as unknown as TorrentDetails,
        token: 'token',
        file,
        isRecommended: true,
        addonUrl: 'https://addon.example',
        preferredLanguage: Language.EN,
        type: StreamType.MOVIE,
        imdbId: 'tt1234567',
      });

      expect(stream).toMatchObject({
        infoHash: 'abc123',
        fileIdx: 0,
        name: 'stremio-ncore-addon',
        behaviorHints: {
          filename: file.name,
          videoSize: file.length,
        },
      });
      expect(stream.url).toContain('/api/auth/token/stream');
      expect(stream.url).toContain('torrentSourceId=source-1');
      expect(stream.description).toContain('Recommended');
    });

    function createTorboxStream(
      isCached: boolean,
      preferredLanguage: Language = Language.EN,
    ) {
      const file = {
        name: 'Movie.720p.mkv',
        path: 'Movie.720p.mkv',
        length: 1024,
        offset: 0,
      } satisfies ParsedTorrentFileDetails;
      const torrent = {
        infoHash: 'abc123',
        sourceId: 'source-1',
        sourceName: 'ncore',
        files: [file],
        isSpeculated: false,
        getLanguage: () => Language.EN,
        getFileResolution: () => 'HD (720p)' as Resolution,
        displayResolution: (resolution: Resolution) => resolution,
        getSeeders: () => 42,
      };
      return convertTorrentToStream({
        torrent: torrent as unknown as TorrentDetails,
        token: 'token',
        file,
        isRecommended: true,
        addonUrl: 'https://addon.example',
        preferredLanguage,
        type: StreamType.MOVIE,
        imdbId: 'tt1234567',
        torbox: { isCached },
      });
    }

    it('torbox cached stream has no infoHash and has cached line', () => {
      const stream = createTorboxStream(true);

      expect(stream.infoHash).toBeUndefined();
      expect(stream.fileIdx).toBeUndefined();
      expect(stream.name).toBe('stremio-ncore-addon ⚡');
      expect(stream.description?.startsWith('⚡ TorBox\n')).toBe(true);
      expect(stream.url).toContain('/api/auth/token/stream');
      expect(stream.url).toContain('infoHash=abc123');
    });

    it('torbox uncached stream has downloads-first line', () => {
      const stream = createTorboxStream(false);

      expect(stream.infoHash).toBeUndefined();
      expect(stream.name).toBe('stremio-ncore-addon');
      expect(stream.description?.startsWith('⏳ Downloads on TorBox first\n')).toBe(true);
    });

    it('uncached line in Hungarian', () => {
      const stream = createTorboxStream(false, Language.HU);

      expect(stream.description?.startsWith('⏳ Először letöltődik a TorBoxra\n')).toBe(
        true,
      );
    });
  });
});
