import { env } from '@server/env';
import { logger } from '@server/logger';
import { HttpStatusCode } from '@server/types/http';
import { AppError } from '@server/utils/errors';
import { fetch, FormData } from 'undici';

import type { TorboxApiTorrent, TorboxResponse, TorboxTorrent } from './torbox.types';

const CHECK_CACHED_CHUNK_SIZE = 100;

function mapTorrent(torrent: TorboxApiTorrent): TorboxTorrent {
  return {
    id: torrent.id,
    hash: torrent.hash.toLowerCase(),
    name: torrent.name,
    downloadFinished: torrent.download_finished ?? false,
    progress: torrent.progress ?? 0,
    downloadState: torrent.download_state ?? 'unknown',
    files: (torrent.files ?? []).map((file) => ({
      id: file.id,
      name: file.name,
      shortName: file.short_name,
      size: file.size,
    })),
  };
}

export class TorboxService {
  private async request<T>(
    apiKey: string,
    path: string,
    {
      query = {},
      init = {},
    }: {
      query?: Record<string, string>;
      init?: { method?: string; body?: FormData };
    } = {},
  ): Promise<{ status: number; body: TorboxResponse<T> }> {
    const url = new URL(path, env.TORBOX_API_URL);
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
    // Never log the token query param
    const loggableUrl = new URL(url);
    loggableUrl.searchParams.delete('token');
    logger.debug(`TorBox request: ${init.method ?? 'GET'} ${loggableUrl.toString()}`);

    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(url.toString(), {
        ...init,
        headers: { Authorization: `Bearer ${apiKey}` },
      });
    } catch (error) {
      throw new AppError(`TorBox request failed: ${loggableUrl.pathname}`, {
        cause: error,
        statusCode: HttpStatusCode.BAD_GATEWAY,
      });
    }

    let body: TorboxResponse<T>;
    try {
      body = (await response.json()) as TorboxResponse<T>;
    } catch (error) {
      throw new AppError(
        `TorBox returned an invalid response (${response.status}) for ${loggableUrl.pathname}`,
        { cause: error, statusCode: HttpStatusCode.BAD_GATEWAY },
      );
    }
    return { status: response.status, body };
  }

  private throwTorboxError(action: string, body: TorboxResponse<unknown>): never {
    const reason =
      [body.error, body.detail].filter(Boolean).join(': ') || 'unknown error';
    throw new AppError(`TorBox failed to ${action}: ${reason}`, {
      statusCode: HttpStatusCode.BAD_GATEWAY,
    });
  }

  public async validateKey(apiKey: string): Promise<boolean> {
    const { status, body } = await this.request<unknown>(apiKey, '/v1/api/user/me');
    if (
      status === HttpStatusCode.UNAUTHORIZED ||
      status === HttpStatusCode.FORBIDDEN ||
      !body.success
    ) {
      return false;
    }
    return true;
  }

  public async checkCached(apiKey: string, hashes: string[]): Promise<Set<string>> {
    const cached = new Set<string>();
    for (let i = 0; i < hashes.length; i += CHECK_CACHED_CHUNK_SIZE) {
      const chunk = hashes.slice(i, i + CHECK_CACHED_CHUNK_SIZE);
      const { body } = await this.request<{ hash: string }[] | null>(
        apiKey,
        '/v1/api/torrents/checkcached',
        { query: { hash: chunk.join(','), format: 'list' } },
      );
      if (!body.success) {
        this.throwTorboxError('check cached torrents', body);
      }
      for (const item of body.data ?? []) {
        cached.add(item.hash.toLowerCase());
      }
    }
    return cached;
  }

  public async createTorrent(
    apiKey: string,
    { torrentBuffer, name }: { torrentBuffer: Buffer; name: string },
  ): Promise<{ torrentId: number; hash: string }> {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(torrentBuffer)]), `${name}.torrent`);
    form.set('name', name);
    form.set('seed', '2');
    form.set('allow_zip', 'false');

    const { body } = await this.request<{ torrent_id: number; hash: string } | null>(
      apiKey,
      '/v1/api/torrents/createtorrent',
      { init: { method: 'POST', body: form } },
    );
    if (!body.success || !body.data) {
      this.throwTorboxError(`add torrent "${name}"`, body);
    }
    return { torrentId: body.data.torrent_id, hash: body.data.hash.toLowerCase() };
  }

  public async getTorrent(
    apiKey: string,
    torrentId: number,
  ): Promise<TorboxTorrent | null> {
    const { body } = await this.request<TorboxApiTorrent | null>(
      apiKey,
      '/v1/api/torrents/mylist',
      { query: { id: `${torrentId}`, bypass_cache: 'true' } },
    );
    if (!body.success || !body.data) {
      return null;
    }
    return mapTorrent(body.data);
  }

  public async findTorrentByHash(
    apiKey: string,
    infoHash: string,
  ): Promise<TorboxTorrent | null> {
    const { body } = await this.request<TorboxApiTorrent[] | null>(
      apiKey,
      '/v1/api/torrents/mylist',
      { query: { bypass_cache: 'true' } },
    );
    if (!body.success) {
      this.throwTorboxError('list torrents', body);
    }
    const match = (body.data ?? []).find(
      (torrent) => torrent.hash.toLowerCase() === infoHash.toLowerCase(),
    );
    return match ? mapTorrent(match) : null;
  }

  public async getDownloadLink(
    apiKey: string,
    { torrentId, fileId, userIp }: { torrentId: number; fileId: number; userIp?: string },
  ): Promise<string> {
    const query: Record<string, string> = {
      token: apiKey,
      torrent_id: `${torrentId}`,
      file_id: `${fileId}`,
    };
    if (userIp) {
      query.user_ip = userIp;
    }
    const { body } = await this.request<string | null>(
      apiKey,
      '/v1/api/torrents/requestdl',
      { query },
    );
    if (!body.success || !body.data) {
      this.throwTorboxError('create a download link', body);
    }
    return body.data;
  }
}
