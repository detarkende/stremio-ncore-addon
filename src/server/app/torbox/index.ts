import { ncoreService } from '../ncore';
import { TorboxService } from './torbox.service';
import { TorboxStore } from './torbox.store';
export type { TorboxFile, TorboxTorrent } from './torbox.types';

export const torboxService = new TorboxService();
export const torboxStore = new TorboxStore(torboxService, ncoreService);
