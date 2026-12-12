import type { Resolution } from '@server/app/user/user.types';
import { Language } from '@server/app/user/user.types';
import { env } from '@server/env';
import { formatBytes } from '@server/utils/bytes';
import { AppError } from '@server/utils/errors';
import { rateList } from '@server/utils/rate-list';
import type { Stream } from 'stremio-addon-sdk';
import { fetch } from 'undici';

import type { TorrentDetails, ParsedTorrentFileDetails } from '../torrent/index';
import type { StreamType } from './stream.constants';
import { languageEmojiMap } from './stream.constants';
import { cinemetaResponseSchema, type CinemetaResponse } from './stream.schema';

export async function getCinemetaData(
  type: StreamType,
  imdbId: string,
): Promise<CinemetaResponse> {
  try {
    const cinemetaUrl = `${env.CINEMETA_URL}/meta/${type}/${imdbId}.json`;
    const response = await fetch(cinemetaUrl);
    if (!response.ok) {
      throw new AppError('Failed to fetch metadata from Cinemeta.', { cause: response });
    }
    const respionseData = await response.json();
    const parseResult = cinemetaResponseSchema.safeParse(respionseData);
    if (parseResult.success) {
      return parseResult.data;
    }
    throw new AppError('Invalid response from Cinemeta', { cause: parseResult.error });
  } catch (error) {
    throw new AppError('Error fetching metadata from Cinemeta', { cause: error });
  }
}

export function orderTorrents<T extends TorrentDetails>({
  torrents,
  preferences: { preferredLanguage, preferredResolutions },
  type,
  season,
  episode,
}: {
  torrents: T[];
  preferences: {
    preferredLanguage: Language;
    preferredResolutions: Resolution[];
  };
  type: StreamType;
  season: string;
  episode: string;
}): T[] {
  return rateList(torrents, [
    (torrent) => (preferredLanguage === torrent.getLanguage() ? 3 : 0),
    (torrent) => {
      // By this point, we have filtered out torrents where the searched file is not found
      const file = torrent.getSearchedFile({
        season,
        episode,
        type,
      }) as ParsedTorrentFileDetails;
      const resolution = torrent.getFileResolution(file.name);
      return preferredResolutions.includes(resolution) ? 2 : 0;
    },
  ]);
}

export function convertTorrentToStream({
  torrent,
  token,
  file,
  isRecommended,
  addonUrl,
  preferredLanguage,
  type,
  imdbId,
  torbox,
}: {
  torrent: TorrentDetails;
  token: string;
  file: ParsedTorrentFileDetails;
  isRecommended: boolean;
  preferredLanguage: Language;
  addonUrl: string;
  type: StreamType;
  imdbId: string;
  // Set when streams are played through TorBox
  torbox?: { isCached: boolean };
}): Stream {
  const description = getStreamDescription({
    fileName: file.name,
    fileSize: file.length,
    isRecommended,
    isSpeculated: Boolean(torrent.isSpeculated),
    displayLanguage: preferredLanguage,
    torrentLanguage: torrent.getLanguage(),
    resolution: torrent.displayResolution(torrent.getFileResolution(file.name)),
    seeders: torrent.getSeeders(),
    torboxStatus: torbox ? (torbox.isCached ? 'cached' : 'uncached') : undefined,
  });

  const url = new URL(`${addonUrl}/api/auth/${token}/stream`);
  url.searchParams.append('type', type);
  url.searchParams.append('imdbId', imdbId);
  url.searchParams.append('torrentSourceId', torrent.sourceId);
  url.searchParams.append('infoHash', torrent.infoHash);
  url.searchParams.append('filePath', file.path);

  // With TorBox, Stremio must play the URL instead of using its own torrent engine
  const torrentFields = torbox
    ? {}
    : { infoHash: torrent.infoHash, fileIdx: torrent.files.indexOf(file) };

  return {
    ...torrentFields,
    url: url.toString(),
    description,
    name: torbox?.isCached ? 'stremio-ncore-addon ⚡' : 'stremio-ncore-addon',
    behaviorHints: {
      filename: file.name,
      bingeGroup: `stremio-ncore-addon/${torrent.sourceName}/${torrent.sourceId}`,
      videoSize: file.length,
      notWebReady: true,
    },
  };
}

export function getStreamDescription({
  displayLanguage,
  torrentLanguage,
  fileName,
  fileSize,
  isRecommended,
  isSpeculated,
  resolution,
  seeders,
  torboxStatus,
}: {
  displayLanguage: Language;
  torrentLanguage: Language;
  isRecommended: boolean;
  isSpeculated: boolean;
  fileSize: number;
  fileName: string;
  resolution: string;
  seeders: number;
  torboxStatus?: 'cached' | 'uncached';
}): string {
  const languageEmoji = languageEmojiMap[torrentLanguage];
  const fileSizeString = formatBytes(fileSize);

  let recommendedLine = '';
  if (isRecommended && !isSpeculated) {
    switch (displayLanguage) {
      case Language.HU:
        recommendedLine = '⭐️ Ajánlott\n';
        break;
      default:
        recommendedLine = '⭐️ Recommended\n';
    }
  }

  let warningLine = '';
  if (isSpeculated) {
    switch (displayLanguage) {
      case Language.HU:
        warningLine = `⚠️ Bizonytalan forrás ⚠️\nEz lehet egy másik torrent!\n`;
        break;
      default:
        warningLine = `⚠️ Speculated source ⚠️\nThis might be a different torrent!\n`;
    }
  }
  let torboxLine = '';
  if (torboxStatus === 'cached') {
    torboxLine = '⚡ TorBox\n';
  } else if (torboxStatus === 'uncached') {
    switch (displayLanguage) {
      case Language.HU:
        torboxLine = '⏳ Először letöltődik a TorBoxra\n';
        break;
      default:
        torboxLine = '⏳ Downloads on TorBox first\n';
    }
  }
  const typeLine = `${languageEmoji} | ${resolution} | ${fileSizeString}\n`;
  const title = `${fileName}\n`;
  const seedersString = `⬆️ ${seeders}`;
  const description =
    torboxLine + warningLine + recommendedLine + typeLine + title + seedersString;
  return description;
}
