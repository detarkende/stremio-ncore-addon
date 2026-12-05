// oxlint-disable no-console
import type { InspectColor } from 'node:util';
export const logLevels = ['debug', 'info', 'warn', 'error', 'fatal'] as const;

export type LogLevel = (typeof logLevels)[number];

interface LogLevelData {
  logFunction: (message: string, ...args: any[]) => void;
  label: string;
  labelStyles: InspectColor[];
}

export const logLevelFunctions: Record<LogLevel, LogLevelData> = {
  debug: { logFunction: console.debug, label: 'DEBUG', labelStyles: ['cyan'] },
  info: { logFunction: console.info, label: 'INFO', labelStyles: ['bgBlueBright'] },
  warn: { logFunction: console.warn, label: 'WARN', labelStyles: ['bgYellow'] },
  error: { logFunction: console.error, label: 'ERROR', labelStyles: ['bgRedBright'] },
  fatal: { logFunction: console.error, label: 'FATAL', labelStyles: ['bgRedBright'] },
};
