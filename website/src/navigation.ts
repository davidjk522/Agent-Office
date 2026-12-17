import { getPermalink } from './utils/permalinks';

export const REPOSITORY = 'https://github.com/davidjk522/Agent-Office';

/** A section of the homepage, from any page. Not built with getPermalink alone: it would end the anchor with a slash. */
const section = (id: string) => `${getPermalink('/')}#${id}`;

export const headerData = {
  links: [
    { text: '기능', href: section('features') },
    { text: '캐릭터', href: section('characters') },
    { text: 'Claude Code', href: section('claude-code') },
    { text: '질문', href: section('faq') },
  ],
  actions: [{ variant: 'primary' as const, text: '실행해 보기', href: section('start') }],
};

export const footerData = {
  links: [
    {
      title: '프로젝트',
      links: [
        { text: 'GitHub 저장소', href: REPOSITORY },
        { text: '사용 설명서 (영어)', href: `${REPOSITORY}#readme` },
        { text: '문제 알리기', href: `${REPOSITORY}/issues` },
      ],
    },
  ],
  secondaryLinks: [],
  socialLinks: [{ ariaLabel: 'GitHub', icon: 'tabler:brand-github', href: REPOSITORY }],
  footNote: `Anthropic이나 GitHub의 공식 제품이 아닙니다. 홈페이지 템플릿: <a class="underline" href="https://github.com/arthelokyo/astrowind">AstroWind</a> (MIT)`,
};
