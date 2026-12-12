import { TorboxService } from './torbox.service';
export type { TorboxFile, TorboxTorrent } from './torbox.types';

export const torboxService = new TorboxService();
