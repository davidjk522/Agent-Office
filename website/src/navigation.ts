import { HOME, texts, type Language } from './i18n';
import { getPermalink } from './utils/permalinks';

export const REPOSITORY = 'https://github.com/davidjk522/Agent-Office';

export const headerData = (language: Language) => {
  const { menu } = texts[language];
  const homeHref = getPermalink(HOME[language]);
  // Not built with getPermalink alone: it would end the anchor with a slash.
  const section = (id: string) => `${homeHref}#${id}`;
  return {
    homeHref,
    links: [
      { text: menu.features, href: section('features') },
      { text: menu.characters, href: section('characters') },
      { text: menu.claudeCode, href: section('claude-code') },
      { text: menu.faq, href: section('faq') },
      language === 'ko'
        ? { text: 'English', href: getPermalink(HOME.en) }
        : { text: '한국어', href: getPermalink(HOME.ko) },
    ],
    actions: [{ variant: 'primary' as const, text: menu.start, href: section('start') }],
  };
};

export const footerData = (language: Language) => {
  const { footer } = texts[language];
  return {
    homeHref: getPermalink(HOME[language]),
    links: [
      {
        title: footer.project,
        links: [
          { text: footer.repository, href: REPOSITORY },
          { text: footer.manual, href: `${REPOSITORY}#readme` },
          { text: footer.issues, href: `${REPOSITORY}/issues` },
          { text: footer.license, href: `${REPOSITORY}/blob/main/LICENSE` },
        ],
      },
    ],
    secondaryLinks: [],
    socialLinks: [{ ariaLabel: 'GitHub', icon: 'tabler:brand-github', href: REPOSITORY }],
    footNote: `${footer.note} <a class="underline" href="https://github.com/arthelokyo/astrowind">AstroWind</a> (MIT)`,
  };
};
