import { NcoreService } from '@server/app/ncore/ncore.service';
import { db } from '@server/db';
import { torboxTorrentsTable } from '@server/db/schema';
import { configureApp } from '@server/test-utils/config';
import { AppError } from '@server/utils/errors';
import { eq } from 'drizzle-orm';

import * as torrentFileUtils from '../../torrent/torrent-file.utils';
import { TorboxService } from '../torbox.service';
import { TorboxStore } from '../torbox.store';
import type { TorboxTorrent } from '../torbox.types';

describe('TorboxStore', () => {
  const infoHash = 'abcdef1234567890abcdef1234567890abcdef12';
  const torrentSourceId = '1234567';
  const torrentBuffer = Buffer.from('torrent-file');

  let torboxService: TorboxService;
  let ncoreService: NcoreService;
  let store: TorboxStore;

  function createTorboxTorrent(id: number): TorboxTorrent {
    return {
      id,
      hash: infoHash,
      name: 'The.Movie.2026',
      downloadFinished: false,
      progress: 0,
      downloadState: 'downloading',
      files: [],
    };
  }

  function getMapping() {
    return db
      .select()
      .from(torboxTorrentsTable)
      .where(eq(torboxTorrentsTable.infoHash, infoHash))
      .get();
  }

  function insertMapping(torboxId: number) {
    db.insert(torboxTorrentsTable).values({ infoHash, torboxId }).run();
  }

  beforeEach(() => {
    configureApp({ downloadTarget: 'torbox', torboxApiKey: 'KEY' });
    torboxService = new TorboxService();
    ncoreService = new NcoreService();
    vi.spyOn(ncoreService, 'getTorrentUrlByNcoreId').mockResolvedValue(
      'https://ncore.test/1234567',
    );
    vi.spyOn(torrentFileUtils, 'downloadAndParseTorrent').mockResolvedValue({
      torrentBuffer,
      torrentFileData: { infoHash, name: 'The.Movie.2026', files: [] },
    });
    store = new TorboxStore(torboxService, ncoreService);
  });

  it('uploads and stores mapping on first call', async () => {
    const createTorrentSpy = vi
      .spyOn(torboxService, 'createTorrent')
      .mockResolvedValue({ torrentId: 5, hash: infoHash });
    vi.spyOn(torboxService, 'getTorrent').mockResolvedValue(createTorboxTorrent(5));

    const torrent = await store.ensureTorrent({ infoHash, torrentSourceId });

    expect(torrent.id).toBe(5);
    expect(createTorrentSpy).toHaveBeenCalledOnce();
    expect(createTorrentSpy).toHaveBeenCalledWith('KEY', {
      torrentBuffer,
      name: 'The.Movie.2026',
    });
    expect(getMapping()?.torboxId).toBe(5);
  });

  it('uses mapping without re-uploading', async () => {
    insertMapping(5);
    const createTorrentSpy = vi.spyOn(torboxService, 'createTorrent');
    vi.spyOn(torboxService, 'getTorrent').mockResolvedValue(createTorboxTorrent(5));

    const torrent = await store.ensureTorrent({ infoHash, torrentSourceId });

    expect(torrent.id).toBe(5);
    expect(createTorrentSpy).not.toHaveBeenCalled();
    expect(torrentFileUtils.downloadAndParseTorrent).not.toHaveBeenCalled();
  });

  it('re-uploads when the mapped TorBox torrent no longer exists', async () => {
    insertMapping(5);
    vi.spyOn(torboxService, 'getTorrent').mockImplementation(async (_key, id) =>
      id === 5 ? null : createTorboxTorrent(id),
    );
    vi.spyOn(torboxService, 'createTorrent').mockResolvedValue({
      torrentId: 9,
      hash: infoHash,
    });

    const torrent = await store.ensureTorrent({ infoHash, torrentSourceId });

    expect(torrent.id).toBe(9);
    expect(getMapping()?.torboxId).toBe(9);
  });

  it('does not re-upload when the TorBox lookup fails', async () => {
    insertMapping(5);
    vi.spyOn(torboxService, 'getTorrent').mockRejectedValue(
      new AppError('TorBox failed to get torrent 5: RATE_LIMIT_EXCEEDED'),
    );
    const createTorrentSpy = vi.spyOn(torboxService, 'createTorrent');

    await expect(store.ensureTorrent({ infoHash, torrentSourceId })).rejects.toThrow(
      'RATE_LIMIT_EXCEEDED',
    );
    expect(createTorrentSpy).not.toHaveBeenCalled();
    expect(getMapping()?.torboxId).toBe(5);
  });

  it('reuses the existing TorBox torrent when createtorrent reports it already exists', async () => {
    vi.spyOn(torboxService, 'createTorrent').mockRejectedValue(
      new AppError('TorBox failed to add torrent "x": DOWNLOAD_EXISTS: already exists'),
    );
    vi.spyOn(torboxService, 'findTorrentByHash').mockResolvedValue(
      createTorboxTorrent(11),
    );
    vi.spyOn(torboxService, 'getTorrent').mockResolvedValue(createTorboxTorrent(11));

    const torrent = await store.ensureTorrent({ infoHash, torrentSourceId });

    expect(torrent.id).toBe(11);
    expect(getMapping()?.torboxId).toBe(11);
  });

  it('rethrows createtorrent errors that are not duplicates', async () => {
    vi.spyOn(torboxService, 'createTorrent').mockRejectedValue(
      new AppError('TorBox failed to add torrent "x": ACTIVE_LIMIT'),
    );
    const findSpy = vi.spyOn(torboxService, 'findTorrentByHash');

    await expect(store.ensureTorrent({ infoHash, torrentSourceId })).rejects.toThrow(
      'ACTIVE_LIMIT',
    );
    expect(findSpy).not.toHaveBeenCalled();
    expect(getMapping()).toBeUndefined();
  });

  it('dedupes concurrent calls', async () => {
    const createTorrentSpy = vi
      .spyOn(torboxService, 'createTorrent')
      .mockResolvedValue({ torrentId: 5, hash: infoHash });
    vi.spyOn(torboxService, 'getTorrent').mockResolvedValue(createTorboxTorrent(5));

    const [first, second] = await Promise.all([
      store.ensureTorrent({ infoHash, torrentSourceId }),
      store.ensureTorrent({ infoHash, torrentSourceId }),
    ]);

    expect(createTorrentSpy).toHaveBeenCalledOnce();
    expect(first.id).toBe(5);
    expect(second.id).toBe(5);
  });

  it('throws when no API key configured', async () => {
    db.delete(torboxTorrentsTable).run();
    const { configurationTable } = await import('@server/db/schema');
    db.update(configurationTable).set({ torboxApiKey: null }).run();

    expect(() => store.getApiKeyOrThrow()).toThrow(
      'TorBox is selected but no API key is configured.',
    );
    await expect(store.ensureTorrent({ infoHash, torrentSourceId })).rejects.toThrow(
      'TorBox is selected but no API key is configured.',
    );
  });
});
