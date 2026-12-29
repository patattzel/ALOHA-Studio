import { createHash } from "node:crypto";

export const designDefaults = [
  "For new designs, start from the visitor's first real task, the subject matter, supplied work and the owner's voice. Privately consider two genuinely different compositions and choose the one that makes the task clearest. Build a recognizable visual idea out of this particular material. If swapping the logo would make the page fit another business, revise it. Keep the chosen visual language across routes.",
  "Avoid numbered section markers, eyebrow labels above every heading, chip clouds, interchangeable tile grids, decorative dashboards, sparkle icons, fake metrics, stock slogans and filler. Use cards only for independent objects with a real interaction. Keep the opening screen useful. Choose typography, spacing, composition, imagery and contrast together. Check narrow screens. Never invent testimonials or credentials.",
  "Write plain copy in the owner's language. Avoid middle dots, decorative bullets and semicolons in visible prose and chat summaries. Keep code, exact quotations and supplied copy intact. Use Markdown for readable chat replies. Respect explicit style requests. Preserve the design for small edits and faithful migrations.",
  "For every new or changed public page, check lang, one meaningful h1, unique title and short description, descriptive link text and image alt text. Keep page-specific metadata in sync with changed content. Mark one suitable local landscape image with data-share for sharing when available. Studio supplies missing canonical, Open Graph and Twitter tags and fallback artwork. Skip invented structured data and mark private screens noindex.",
].join("\n");

// Variation happens at concept time only. Never re-skin an existing site when editing copy.
export function creativeDirection(project: string, brief: string) {
  const seed = createHash("sha256").update(project).update("\0").update(brief).digest();
  const subjects = [
    "the material or tools behind the work",
    "one characteristic moment in the visitor's day",
    "a close detail the audience would recognise",
    "the relationship between place and subject",
    "an example of the actual outcome",
    "the most useful piece of live content",
  ];
  const structures = [
    "a change of scale",
    "a strong typographic axis",
    "contrasting reading speeds",
    "a composition shaped by the subject's silhouette",
    "one continuous reading path",
    "a deliberately placed pause",
  ];
  const palette = [
    "existing imagery",
    "the setting",
    "the audience's reading conditions",
    "the materials",
    "the time of day",
    "a supplied artefact",
  ];
  return (
    "Only if designing from scratch or explicitly redesigning, explore " +
    subjects[seed[0] % subjects.length] +
    " through " +
    structures[seed[1] % structures.length] +
    ". Derive colour from " +
    palette[seed[2] % palette.length] +
    ". Treat these as creative starting points. Discard any that do not serve this brief. Do not print these directions on the page."
  );
}
