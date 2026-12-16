import { EN_SOCIAL_ACK_LEAD, EN_SOCIAL_BACK_REFERENCE, EN_SOCIAL_CONTENT_CUE_PATTERNS, EN_SOCIAL_FILLER_TOKENS, EN_SOCIAL_NEW_CONTENT } from '../lexicon/language-packs/en.js';
import { ZH_SOCIAL_ACK_LEAD, ZH_SOCIAL_BACK_REFERENCE, ZH_SOCIAL_CONTENT_CUE_PATTERNS, ZH_SOCIAL_FILLER_TOKENS, ZH_SOCIAL_NEW_CONTENT } from '../lexicon/language-packs/zh.js';

export interface SocialTurnResources {
  fillerTokens: readonly string[];
  contentCuePatterns: readonly RegExp[];
  backReference: RegExp;
  newContent: RegExp;
  ackLead: RegExp;
}

const ZH: SocialTurnResources = {
  fillerTokens: ZH_SOCIAL_FILLER_TOKENS,
  contentCuePatterns: ZH_SOCIAL_CONTENT_CUE_PATTERNS,
  backReference: ZH_SOCIAL_BACK_REFERENCE,
  newContent: ZH_SOCIAL_NEW_CONTENT,
  ackLead: ZH_SOCIAL_ACK_LEAD,
};

const EN: SocialTurnResources = {
  fillerTokens: EN_SOCIAL_FILLER_TOKENS,
  contentCuePatterns: EN_SOCIAL_CONTENT_CUE_PATTERNS,
  backReference: EN_SOCIAL_BACK_REFERENCE,
  newContent: EN_SOCIAL_NEW_CONTENT,
  ackLead: EN_SOCIAL_ACK_LEAD,
};

export const SOCIAL_TURN_PACKS: Readonly<Record<string, SocialTurnResources>> = { zh: ZH, en: EN };

export const DEFAULT_LANGUAGE = 'zh';

let configuredLanguage: string | undefined;

export function setConfiguredLanguage(language?: string | null): void {
  configuredLanguage = typeof language === 'string' && language.trim() ? language.trim().toLowerCase() : undefined;
}

export function socialTurnResources(language?: string | null): SocialTurnResources {
  const source = language ?? configuredLanguage;
  const key = typeof source === 'string' ? source.trim().toLowerCase().split(/[-_]/)[0]! : '';
  return SOCIAL_TURN_PACKS[key] ?? SOCIAL_TURN_PACKS[DEFAULT_LANGUAGE]!;
}
