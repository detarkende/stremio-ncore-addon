export class NcoreTorrentNotFoundError extends Error {
  constructor(ncoreId: string) {
    super(`Torrent with nCore ID ${ncoreId} not found`);
    this.name = 'NcoreTorrentNotFoundError';
  }
}

export class NcoreLoginError extends Error {
  details: Record<string, unknown>;

  constructor(message: string, details: Record<string, unknown>) {
    const { cause, ...rest } = details;
    super(message, { cause });
    this.name = 'NcoreLoginError';
    this.details = rest;
  }
}
