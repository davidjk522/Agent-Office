type Item = { title: string; description: string };
type Pictured = Item & { imageAlt: string };

/** Everything the homepage says, in one language. Icons and images belong to the page itself. */
export type HomeText = {
  title: string;
  description: string;
  menu: Record<'features' | 'characters' | 'claudeCode' | 'faq' | 'start', string>;
  footer: Record<'project' | 'repository' | 'manual' | 'issues' | 'license' | 'note', string>;
  hero: Record<'title' | 'subtitle' | 'repository' | 'video' | 'caption', string>;
  features: { title: string; subtitle: string; items: [Item, Item, Item, Item, Item, Item] };
  characters: { title: string; subtitle: string; items: [Pictured, Pictured, Pictured, Pictured] };
  claudeCode: { title: string; subtitle: string; items: [Item, Item, Item] };
  numbers: { title: string; imageAlt: string; items: Item[] };
  start: { title: string; subtitle: string; copy: string; copied: string; items: [Item, Item, Item] };
  faq: { title: string; items: Item[] };
};
