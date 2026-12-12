import { db } from '@server/db';
import { torboxTorrentsTable } from '@server/db/schema';
import { logger } from '@server/logger';
import { HttpStatusCode } from '@server/types/http';
import { AppError } from '@server/utils/errors';
import { eq } from 'drizzle-orm';

import { getTorboxApiKey } from '../config/config.utils';
import type { NcoreService } from '../ncore/ncore.service';
import { downloadAndParseTorrent } from '../torrent/torrent-file.utils';
import type { TorboxService } from './torbox.service';
import type { TorboxTorrent } from './torbox.types';

// TorBox reports a duplicate download in different ways, so match loosely.
const DUPLICATE_DOWNLOAD_PATTERN = /exist|duplicate/i;

export class TorboxStore {
  // Torrents currently being added to TorBox. Prevents concurrent duplicate uploads.
  private pendingTorrents = new Map<string, Promise<TorboxTorrent>>();

  private torboxService: TorboxService;
  private ncoreService: NcoreService;

  constructor(torboxService: TorboxService, ncoreService: NcoreService) {
    this.torboxService = torboxService;
    this.ncoreService = ncoreService;
  }

  public getApiKeyOrThrow(): string {
    const apiKey = getTorboxApiKey();
    if (!apiKey) {
      throw new AppError('TorBox is selected but no API key is configured.', {
        statusCode: HttpStatusCode.INTERNAL_SERVER_ERROR,
      });
    }
    return apiKey;
  }

  public async ensureTorrent({
    infoHash,
    torrentSourceId,
  }: {
    infoHash: string;
    torrentSourceId: string;
  }): Promise<TorboxTorrent> {
    const pending = this.pendingTorrents.get(infoHash);
    if (pending) {
      return pending;
    }

    const promise = this.resolveTorrent({ infoHash, torrentSourceId });
    this.pendingTorrents.set(infoHash, promise);
    try {
      return await promise;
    } finally {
      if (this.pendingTorrents.get(infoHash) === promise) {
        this.pendingTorrents.delete(infoHash);
      }
    }
  }

  private async resolveTorrent({
    infoHash,
    torrentSourceId,
  }: {
    infoHash: string;
    torrentSourceId: string;
  }): Promise<TorboxTorrent> {
    const apiKey = this.getApiKeyOrThrow();

    const mapping = db
      .select({ torboxId: torboxTorrentsTable.torboxId })
      .from(torboxTorrentsTable)
      .where(eq(torboxTorrentsTable.infoHash, infoHash))
      .get();
    if (mapping) {
      const torrent = await this.torboxService.getTorrent(apiKey, mapping.torboxId);
      if (torrent) {
        return torrent;
      }
      logger.info(
        `TorBox torrent ${mapping.torboxId} for ${infoHash} no longer exists, re-uploading`,
      );
    }

    const torboxId = await this.uploadTorrent(apiKey, { infoHash, torrentSourceId });
    db.insert(torboxTorrentsTable)
      .values({ infoHash, torboxId })
      .onConflictDoUpdate({ target: torboxTorrentsTable.infoHash, set: { torboxId } })
      .run();

    const torrent = await this.torboxService.getTorrent(apiKey, torboxId);
    if (!torrent) {
      throw new AppError(
        `TorBox torrent ${torboxId} for ${infoHash} could not be found`,
        {
          statusCode: HttpStatusCode.BAD_GATEWAY,
        },
      );
    }
    return torrent;
  }

  private async uploadTorrent(
    apiKey: string,
    { infoHash, torrentSourceId }: { infoHash: string; torrentSourceId: string },
  ): Promise<number> {
    const ncoreUrl = await this.ncoreService.getTorrentUrlByNcoreId(torrentSourceId);
    const { torrentBuffer, torrentFileData } = await downloadAndParseTorrent(ncoreUrl);
    try {
      const { torrentId } = await this.torboxService.createTorrent(apiKey, {
        torrentBuffer,
        name: torrentFileData.name,
      });
      logger.info(`Added torrent "${torrentFileData.name}" to TorBox (${torrentId})`);
      return torrentId;
    } catch (error) {
      if (!(error instanceof Error) || !DUPLICATE_DOWNLOAD_PATTERN.test(error.message)) {
        throw error;
      }
      const existing = await this.torboxService.findTorrentByHash(apiKey, infoHash);
      if (!existing) {
        throw error;
      }
      logger.info(`Torrent ${infoHash} already exists on TorBox (${existing.id})`);
      return existing.id;
    }
  }
}
