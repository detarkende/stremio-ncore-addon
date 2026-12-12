import { Hono } from 'hono';

import type { TorboxFile } from '../torbox.types';
import { findTorboxFile, getClientIp } from '../torbox.utils';

describe('torbox utils', () => {
  describe('findTorboxFile', () => {
    const filePath = 'The.Movie.2026/The.Movie.2026.mkv';
    const file = (id: number, name: string, size = 1024): TorboxFile => ({
      id,
      name,
      shortName: name.split('/').at(-1)!,
      size,
    });

    it('matches exact path', () => {
      const files = [file(1, 'The.Movie.2026/sample.mkv'), file(2, filePath)];

      expect(findTorboxFile(files, filePath)?.id).toBe(2);
    });

    it('matches when TorBox adds a root folder', () => {
      const files = [file(3, 'x/The.Movie.2026/The.Movie.2026.mkv')];

      expect(findTorboxFile(files, filePath)?.id).toBe(3);
    });

    it('matches file by basename and size', () => {
      const files = [file(4, 'Renamed/The.Movie.2026.mkv', 1024)];

      expect(findTorboxFile(files, filePath, 1024)?.id).toBe(4);
    });

    it('returns null on size mismatch', () => {
      const files = [file(4, 'Renamed/The.Movie.2026.mkv', 999)];

      expect(findTorboxFile(files, filePath, 1024)).toBeNull();
    });

    it('returns null when nothing matches', () => {
      expect(findTorboxFile([file(5, 'Other/other.mkv')], filePath)).toBeNull();
    });
  });

  describe('getClientIp', () => {
    async function requestIp(headers: Record<string, string>) {
      const app = new Hono().get('/', (c) => c.text(getClientIp(c) ?? 'none'));
      const response = await app.request('/', { headers });
      return response.text();
    }

    it('prefers x-forwarded-for', async () => {
      expect(await requestIp({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })).toBe('1.2.3.4');
    });

    it('returns undefined when no address is available', async () => {
      expect(await requestIp({})).toBe('none');
    });
  });
});
