export type Research = {
  query: string;
  urls: string[];
  mode: "report" | "article" | "audit";
  language: "de" | "en" | "fr" | "it";
  author?: string;
  render?: boolean;
};
export function inferResearch(text: string): Research | undefined {
  const t = text.trim();
  if (
    !/^(?:(?:bitte|please|kannst du|can you)\s+){0,3}(?:recherchier\w*|recherche\b|research\b|search the web|suche im (?:web|internet)|(?:schreib\w*|verfass\w*|erstelle?|write|create|draft)\b.{0,90}\b(?:blog(?:artikel|post|beitrag)?|article|artikel)\b)|\b(?:webrecherche|web research)\b/i.test(
      t,
    )
  )
    return;
  const urls = t.match(/https:\/\/[^\s<>"]+/gi)?.map((s) => s.replace(/[).,]+$/, "")) ?? [];
  const de =
    /\b(?:recherch\w*|artikel|schreib\w*|zum|über|erstelle?|verfass\w*|suche|bitte|blogartikel|blogbeitrag)\b/i.test(
      t,
    );
  const query = t
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/^.*?\b(?:zum Thema|zum thema|about|on) |^.*?über /i, "")
    .replace(
      /^(?:bitte |please )?(?:recherchier\w*|research|search the web|suche im (?:web|internet))\s*/i,
      "",
    )
    .split(/[\n.!?]|, | (?:und (?:schreib|erstell|füg)|and (?:write|create|draft))/i)[0]
    .trim()
    .slice(0, 160);
  return {
    query,
    urls,
    mode: /\b(?:artikel|article|blog\w*|post|beitrag)\b/i.test(t) ? "article" : "report",
    language: de ? "de" : "en",
  };
}
export type Schedule = {
  id: string;
  brief: string;
  research: Research;
  period: "weekly" | "monthly";
  day: number;
  hour: number;
  next: string;
  last?: string;
  status?: string;
};
