import { styleText } from 'node:util';

import { logLevels, logLevelFunctions, type LogLevel } from './logger.constants';

export class Logger {
  #lowestLogLevelIndex: number;

  constructor(level: LogLevel) {
    this.#lowestLogLevelIndex = logLevels.indexOf(level);
  }

  #log(level: LogLevel, message: string, ...details: unknown[]) {
    if (logLevels.indexOf(level) < this.#lowestLogLevelIndex) return;
    const { logFunction, label, labelStyles } = logLevelFunctions[level];
    const date = new Date().toISOString().split('.')[0].replace('T', ' ');
    const styledLabel = styleText(labelStyles, ` ${label.padEnd(5)} `);
    logFunction(`${date} | ${styledLabel} ${message}`, ...details);
  }

  setLogLevel(level: LogLevel) {
    this.#lowestLogLevelIndex = logLevels.indexOf(level);
  }

  debug(message: string, ...details: unknown[]) {
    this.#log('debug', message, ...details);
  }
  info(message: string, ...details: unknown[]) {
    this.#log('info', message, ...details);
  }
  warn(message: string, ...details: unknown[]) {
    this.#log('warn', message, ...details);
  }
  error(message: string, ...details: unknown[]) {
    this.#log('error', message, ...details);
  }
  fatal(message: string, ...details: unknown[]) {
    this.#log('fatal', message, ...details);
  }
}

export const logger = new Logger(logLevels[0]); // Default to the lowest log level (debug) Will be set later based on environment variable
