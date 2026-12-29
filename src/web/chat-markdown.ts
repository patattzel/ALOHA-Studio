import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, breaks: true, linkify: false, typographer: false, maxNesting: 16 });
md.validateLink = (href) => {
  try {
    const url = new URL(href);
    if (url.protocol === "file:")
      return url.hostname === "" && url.pathname.startsWith("/app/data/app/repo/");
    return /^https?:$/.test(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
};
md.renderer.rules.link_open = (tokens, i, options, _env, renderer) => {
  if (new URL(String(tokens[i].attrGet("href"))).protocol === "file:") {
    for (let end = i + 1; end < tokens.length; end++) {
      if (tokens[end].type === "link_close") {
        tokens[end].meta = { source: true };
        break;
      }
    }
    return "<code>";
  }
  tokens[i].attrSet("target", "_blank");
  tokens[i].attrSet("rel", "noopener noreferrer nofollow");
  return renderer.renderToken(tokens, i, options);
};
// Provider output must never contact a remote image host automatically.
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
md.renderer.rules.link_close = (tokens, i) => (tokens[i].meta?.source ? "</code>" : "</a>");
md.renderer.rules.table_open = () => '<div class="md-table" tabindex="0"><table>';
md.renderer.rules.table_close = () => "</table></div>";
md.renderer.rules.text = (tokens, index, _options, env) => {
  const value = tokens[index].content;
  return md.utils.escapeHtml(
    env?.prose ? value.replace(/\s+[·•]\s+/g, ", ").replace(/;(?=\s)/g, ",") : value,
  );
};
export function formatSafeRichText(raw: string, prose = false) {
  if (
    raw.length > 32000 ||
    raw.startsWith("Migrate the approved parts of this site into this ALOHA draft.")
  ) {
    const title = raw.startsWith("Migrate the approved parts") ? "Site migration brief" : "Long message";
    return (
      '<details class="long-message"><summary>' +
      title +
      "</summary><pre>" +
      md.utils.escapeHtml(raw) +
      "</pre></details>"
    );
  }
  return '<div class="md">' + md.render(raw, { prose }) + "</div>";
}
