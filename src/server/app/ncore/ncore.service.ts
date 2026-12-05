import { StreamType } from '@server/app/stream/stream.constants';
import { env } from '@server/env';
import { logger } from '@server/logger';
import { AppError } from '@server/utils/errors';
import { getAllPromiseResults } from '@server/utils/get-all-promise-results';
import { createCacheAgent } from '@server/utils/undici';
import { JSDOM } from 'jsdom';
import { fetch, FormData } from 'undici';
import { getSetCookies } from 'undici';

import { downloadAndParseTorrent } from '../torrent/torrent-file.utils';
import { NcoreTorrentDetails } from './ncore-torrent-details';
import { MOVIE_CATEGORY_FILTERS, SERIES_CATEGORY_FILTERS } from './ncore.constants';
import { NcoreLoginError, NcoreTorrentNotFoundError } from './ncore.errors';
import {
  NcoreOrderBy,
  NcoreSearchBy,
  type NcoreQueryParams,
  type NcoreTorrent,
} from './ncore.types';
import { getAllPages, getNcoreSearchResults } from './ncore.utils';

const CACHE_TTL = 1000 * 60 * 15; // 15 minutes

export class NcoreService {
  _cookiesCache = {
    pass: null as string | null,
    cookieExpirationDate: 0,
  };

  private cacheAgent = createCacheAgent({
    methods: ['GET', 'HEAD'],
    cacheByDefault: CACHE_TTL,
  });

  async _getCookies() {
    {
      try {
        const username = env.NCORE_USERNAME;
        const password = env.NCORE_PASSWORD;
        const ncoreUrl = env.NCORE_URL;
        if (
          this._cookiesCache.pass &&
          this._cookiesCache.cookieExpirationDate > Date.now() + 1000
        ) {
          return this._cookiesCache.pass;
        }
        logger.debug(`Fetching nCore cookies`);
        const body = new FormData();
        body.append('set_lang', 'hu');
        body.append('submitted', '1');
        body.append('nev', username);
        body.append('pass', password);
        body.append('ne_leptessen_ki', '1');
        const resp = await fetch(`${ncoreUrl}/login.php`, {
          method: 'POST',
          body,
          redirect: 'manual',
        });

        const setCookies = getSetCookies(resp.headers);
        if (!setCookies.length) {
          throw new NcoreLoginError('No Set-Cookie header received', {
            status: resp.status,
            headers: resp.headers,
          });
        }

        const passCookie = setCookies.find(({ name }) => name === 'pass');

        if (!passCookie || passCookie.value === 'deleted') {
          throw new NcoreLoginError('No pass cookie found', {
            status: resp.status,
            headers: resp.headers,
          });
        }
        const fullCookieString = setCookies
          .map(({ name, value }) => `${name}=${value}`)
          .join('; ');
        this._cookiesCache.pass = fullCookieString;
        if (passCookie.expires) {
          this._cookiesCache.cookieExpirationDate = Number(passCookie.expires);
        }
        logger.debug(`Successfully fetched nCore cookies`);
        return fullCookieString;
      } catch (error) {
        throw new NcoreLoginError('Failed to get cookies from nCore', { cause: error });
      }
    }
  }

  async _getTorrentsForQuery(queryParams: NcoreQueryParams): Promise<NcoreTorrent[]> {
    const baseParams = {
      ...queryParams,
      tipus: 'kivalasztottak_kozott',
      jsons: 'true',
    };

    const cookies = await this._getCookies();

    const results: NcoreTorrent[] = await getAllPages(async (page) => {
      const query = new URLSearchParams({
        ...baseParams,
        oldal: page.toString(),
      });
      const request = await fetch(`${env.NCORE_URL}/torrents.php?${query.toString()}`, {
        headers: {
          cookie: cookies,
        },
        dispatcher: this.cacheAgent,
      });
      const body = (await request.text()) ?? '';
      const pageResponse = getNcoreSearchResults(body);
      return pageResponse;
    });
    return results;
  }

  async _convertNcoreTorrentToTorrentDetails(ncoreTorrents: NcoreTorrent[]) {
    const torrentDetailPromises = ncoreTorrents.map(async (ncoreTorrent) => {
      const { torrentFileData } = await downloadAndParseTorrent(
        ncoreTorrent.download_url,
      );
      return new NcoreTorrentDetails(ncoreTorrent, torrentFileData);
    });
    const [ncoreTorrentDetails, errors] =
      await getAllPromiseResults(torrentDetailPromises);
    if (errors.length > 0) {
      logger.error('Encountered errors while fetching torrent details', errors);
    }
    return ncoreTorrentDetails;
  }

  public async getTorrentsByImdbId({
    imdbId,
    type,
  }: {
    imdbId: string;
    type: StreamType;
  }): Promise<NcoreTorrentDetails[]> {
    const ncoreTorrents = await this._getTorrentsForQuery({
      mire: imdbId,
      miben: NcoreSearchBy.IMDB,
      miszerint: NcoreOrderBy.SEEDERS,
      kivalasztott_tipus:
        type === StreamType.MOVIE ? MOVIE_CATEGORY_FILTERS : SERIES_CATEGORY_FILTERS,
    });

    return this._convertNcoreTorrentToTorrentDetails(ncoreTorrents);
  }

  public async getTorrentsByTitle({
    title,
    type,
  }: {
    title: string;
    type: StreamType;
  }): Promise<NcoreTorrentDetails[]> {
    const ncoreTorrents = await this._getTorrentsForQuery({
      mire: title,
      miben: NcoreSearchBy.NAME,
      miszerint: NcoreOrderBy.SEEDERS,
      kivalasztott_tipus:
        type === StreamType.MOVIE ? MOVIE_CATEGORY_FILTERS : SERIES_CATEGORY_FILTERS,
    });
    return this._convertNcoreTorrentToTorrentDetails(ncoreTorrents);
  }

  public async getTorrentUrlByNcoreId(ncoreId: string): Promise<string> {
    logger.debug(`Getting torrent URL for nCore ID "${ncoreId}"`);
    const cookies = await this._getCookies();
    try {
      const response = await fetch(
        `${env.NCORE_URL}/torrents.php?action=details&id=${ncoreId}`,
        {
          headers: {
            cookie: cookies,
          },
          signal: AbortSignal.timeout(5_000),
          dispatcher: this.cacheAgent,
        },
      );
      if (!response.ok) {
        throw new AppError(
          `Request for the torrent details page of nCore ID "${ncoreId}" failed with status ${response.status}.`,
        );
      }
      const html = await response.text();
      logger.debug(`Successfully fetched torrent details page for nCore ID "${ncoreId}"`);
      const { document } = new JSDOM(html).window;

      const errorTitleBox = document.querySelector('.fobox_fej');
      const errorMessageBox = document.querySelector('.fobox_tartalom');
      if (
        errorTitleBox &&
        errorMessageBox &&
        /HIBA/.test(errorTitleBox.textContent.trim()) &&
        /Nem található az adatbázisunkban \d+ azonosítójú torrent!/.test(
          errorMessageBox.textContent.trim(),
        )
      ) {
        throw new NcoreTorrentNotFoundError(ncoreId);
      }

      const downloadLinkElement = document.querySelector('.download > a');
      const downloadLinkHref = downloadLinkElement?.getAttribute('href');
      if (!downloadLinkElement || !downloadLinkHref) {
        throw new AppError('Failed to find download link on torrent details page', {
          cause: { ncoreId },
        });
      }
      const downloadLink = `${env.NCORE_URL}/${downloadLinkHref}`;
      logger.debug(
        `Successfully extracted torrent download URL for nCore ID "${ncoreId}"`,
      );
      return downloadLink;
    } catch (error) {
      if (error instanceof NcoreTorrentNotFoundError) {
        throw error;
      } else {
        throw new AppError(
          `Failed to get torrent URL from nCore for nCore ID "${ncoreId}"`,
          { cause: error },
        );
      }
    }
  }

  public async getSeedRequiredNcoreInfoHashes(): Promise<string[]> {
    const infoHashes: string[] = [];
    const seedRequiredNcoreIds = await this.getSeedRequiredNcoreIds();
    for (const ncoreId of seedRequiredNcoreIds) {
      try {
        const torrentUrl = await this.getTorrentUrlByNcoreId(ncoreId);
        const { torrentFileData } = await downloadAndParseTorrent(torrentUrl);
        infoHashes.push(torrentFileData.infoHash);
      } catch (e) {
        if (e instanceof NcoreTorrentNotFoundError) {
          logger.warn(
            `Torrent not found for nCore ID "${ncoreId}". Marking as not seed-required`,
            { ncoreId },
          );
        } else {
          throw new AppError(`Failed to get torrent info hash for nCore ID ${ncoreId}`, {
            cause: e,
          });
        }
      }
    }
    return infoHashes;
  }

  public async getSeedRequiredNcoreIds(): Promise<string[]> {
    logger.debug(`Getting seed-required nCore IDs`);
    const cookie = await this._getCookies();

    try {
      const request = await fetch(`${env.NCORE_URL}/hitnrun.php?showall=false`, {
        headers: { cookie },
      });
      const html = await request.text();
      const { document } = new JSDOM(html).window;

      const rows = Array.from(document.querySelectorAll('.hnr_all, .hnr_all2')).filter(
        (row) => {
          const timeRemainingCell = row.querySelector('.hnr_ttimespent');
          return timeRemainingCell?.textContent?.trim() !== '-';
        },
      );

      const seedRequiredNcoreIds = rows.map((row) => {
        const detailsUrl = row.querySelector('.hnr_tname a')?.getAttribute('href') ?? '';
        const searchParams = new URLSearchParams(detailsUrl.split('?')[1] ?? '');
        const ncoreId = searchParams.get('id') ?? '';
        return ncoreId;
      });

      return seedRequiredNcoreIds;
    } catch (error) {
      throw new AppError('Failed to get seed-required nCore IDs', { cause: error });
    }
  }

  public async isNcoreAccessible(): Promise<boolean> {
    try {
      const cookies = await this._getCookies();
      const response = await fetch(`${env.NCORE_URL}/torrents.php`, {
        headers: {
          cookie: cookies,
        },
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        logger.warn(`nCore is not accessible`, {
          status: response.status,
        });
        return false;
      }
      logger.info(`nCore is accessible`);
      return true;
    } catch (error) {
      logger.error('Failed to access nCore', error);
      return false;
    }
  }
}
