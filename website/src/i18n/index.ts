import { en } from './en';
import { ko } from './ko';

export const texts = { ko, en };
export type Language = keyof typeof texts;

/** Where each language lives, below the base path. */
export const HOME: Record<Language, string> = { ko: '/', en: '/en' };
