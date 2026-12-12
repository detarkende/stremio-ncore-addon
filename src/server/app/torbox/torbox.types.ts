export type TorboxFile = {
  id: number;
  name: string;
  shortName: string;
  size: number;
};

export type TorboxTorrent = {
  id: number;
  hash: string;
  name: string;
  downloadFinished: boolean;
  progress: number;
  downloadState: string;
  files: TorboxFile[];
};

export type TorboxResponse<T> = {
  success: boolean;
  error?: string | null;
  detail?: string;
  data: T;
};

export type TorboxApiFile = {
  id: number;
  name: string;
  short_name: string;
  size: number;
};

export type TorboxApiTorrent = {
  id: number;
  hash: string;
  name: string;
  download_finished?: boolean;
  progress?: number;
  download_state?: string;
  files?: TorboxApiFile[] | null;
};
