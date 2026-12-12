export const downloadTargetValues = ['local', 'torbox'] as const;
export type DownloadTarget = (typeof downloadTargetValues)[number];
