import { ROLE_KEYWORDS, type Agent, type RoomCategory } from "@agent-office/shared";

export type WorkCategory = Exclude<RoomCategory, "meeting">;

export type RoleClassification = {
  category: WorkCategory;
  /** Which field decided the category; "default" means nothing matched. */
  matchedBy: "role" | "name" | "responsibilities" | "default";
  keyword?: string;
};

function matchText(text: string): { category: WorkCategory; keyword: string } | undefined {
  const words = text.toLowerCase().split(/[^a-z0-9가-힣]+/).filter(Boolean);
  for (const [category, keywords] of ROLE_KEYWORDS) {
    for (const keyword of keywords) {
      if (words.some((word) => word.startsWith(keyword))) return { category, keyword };
    }
  }
  return undefined;
}

/** Rule-based classification: the role decides first, then the name, then the responsibilities. */
export function classifyRole(agent: Pick<Agent, "role" | "name" | "responsibilities">): RoleClassification {
  const sources = [
    ["role", agent.role],
    ["name", agent.name],
    ["responsibilities", agent.responsibilities.join(" ")],
  ] as const;

  for (const [matchedBy, text] of sources) {
    const match = matchText(text);
    if (match) return { ...match, matchedBy };
  }
  return { category: "general", matchedBy: "default" };
}
