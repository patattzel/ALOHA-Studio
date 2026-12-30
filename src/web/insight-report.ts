import type { InsightReport, VisibleCount } from "../shared/insights.js";
export const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const fmt = (n: VisibleCount) => (n === null ? "—" : n.toLocaleString("en-US"));
const change = (n: VisibleCount, p: VisibleCount) =>
  n === null || p === null ? "—" : (n > p ? "+" : "") + ((n / p - 1) * 100).toFixed(1) + "%";
const stamp = (d: string) =>
  new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
function graph(r: InsightReport) {
  const max = Math.max(...r.series.flatMap((b) => [b.total || 0, b.prior || 0]), 1);
  const detail = r.series.map(
    (b) =>
      b.from +
      (b.from === b.to ? "" : " to " + b.to) +
      ", " +
      (b.total === null ? "below five" : fmt(b.total) + " views") +
      (r.priorFrom ? ", prior " + (b.prior === null ? "below five" : fmt(b.prior)) : ""),
  );
  if (max === 1) return '<p class="iv-note">No interval reached five views. Try a wider range.</p>';
  return (
    "<figure><figcaption><span>Page views</span>" +
    (r.priorFrom ? "<span>Previous period</span>" : "") +
    '<span class="iv-max">Scale 0 to ' +
    fmt(max) +
    '</span></figcaption><div class="iv-plot">' +
    r.series
      .map(
        (b, i) =>
          '<button type="button" aria-label="' +
          esc(detail[i]) +
          '" title="' +
          esc(detail[i]) +
          '" tabindex="' +
          (i === 0 ? 0 : -1) +
          '">' +
          '<i style="height:' +
          (100 * (b.total || 0)) / max +
          '%"></i><i style="height:' +
          (100 * (b.prior || 0)) / max +
          '%"></i></button>',
      )
      .join("") +
    '</div><div class="iv-axis"><span>' +
    stamp(r.from) +
    "</span><span>" +
    stamp(r.to) +
    '</span></div><output aria-live="polite">Select a bar or use the arrow keys to see counts.</output></figure>'
  );
}
export function bindGraph(el: HTMLElement) {
  const points = [...el.querySelectorAll<HTMLButtonElement>(".iv-plot button")];
  points.forEach((point, i) => {
    const read = () => {
      el.querySelector("output")!.textContent = point.title;
    };
    point.onpointerenter = point.onfocus = point.onclick = read;
    point.onkeydown = (e) => {
      const target = (
        { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: points.length - 1 } as Record<string, number>
      )[e.key];
      if (target === undefined) return;
      e.preventDefault();
      if (points[target]) {
        point.tabIndex = -1;
        points[target].tabIndex = 0;
        points[target].focus();
      }
    };
  });
}
function bar(name: string, n: VisibleCount, max: number, extra = "") {
  return (
    '<div class="iv-line"><div><i style="width:' +
    (100 * (n || 0)) / max +
    '%"></i><span>' +
    esc(name) +
    "</span></div><b>" +
    fmt(n) +
    "</b>" +
    extra +
    "</div>"
  );
}
function groups(title: string, list: InsightReport["sources"]) {
  return (
    "<div><h3>" +
    title +
    "</h3>" +
    (list.map((v) => bar(v.name, v.views, list[0].views)).join("") ||
      "<small>Waiting for five views in a group.</small>") +
    "</div>"
  );
}
function paths(r: InsightReport) {
  const rows = [...r.rows].sort((a, b) => (b.total || 0) - (a.total || 0));
  const list = rows.map((v) =>
    bar(
      v.path + (v.path === r.goal ? " (goal)" : ""),
      v.total,
      rows[0]?.total || 1,
      "<span>" + change(v.total, v.prior) + "</span>",
    ),
  );
  return (
    '<h3>Pages</h3><div class="iv-line iv-label"><span>Path</span><span>Views</span><span>Change</span></div>' +
    list.slice(0, 8).join("") +
    (list.length > 8
      ? "<details><summary>Show " + (list.length - 8) + " more</summary>" + list.slice(8).join("") + "</details>"
      : "")
  );
}
function flow(r: InsightReport) {
  if (r.page || !r.funnels.length) return "";
  return (
    "<h3>Funnels</h3><small>Each tab can reach a step once, in order. A later step may fall in a different period.</small>" +
    r.funnels
      .map(
        (f) =>
          '<div class="iv-flow">' +
          f.steps
            .map((s, i) => {
              const prev = f.counts[i - 1],
                n = f.counts[i];
              const ratio = prev && n && prev >= n ? Math.round((n / prev) * 100) + "%" : "—";
              return bar(
                i + 1 + ". " + s,
                n,
                Math.max(1, ...f.counts.map((n) => n || 0)),
                "<span>" + (i === 0 ? "Start" : ratio) + "</span>",
              );
            })
            .join("") +
          "</div>",
      )
      .join("") +
    "<small>Percentages compare a step with the previous one. A dash means the comparison is unavailable.</small>"
  );
}
function idea(r: InsightReport) {
  if (!r.page)
    for (const f of r.funnels) {
      for (let i = 1; i < f.steps.length; i++) {
        const a = f.counts[i - 1],
          b = f.counts[i];
        if (a && b && a >= 20 && b < a * 0.7)
          return (
            "Check the link from " +
            f.steps[i - 1] +
            " to " +
            f.steps[i] +
            ". Step counts fall from " +
            a +
            " to " +
            b +
            ". Test a clearer label and compare the same number of days."
          );
      }
    }
  const drop = r.rows
    .filter((v) => v.total && v.prior && v.prior >= 20 && v.total < v.prior * 0.8)
    .sort((a, b) => b.prior! - b.total! - (a.prior! - a.total!))[0];
  if (drop)
    return (
      drop.path +
      " fell from " +
      drop.prior +
      " to " +
      drop.total +
      " views. Check incoming links and search snippets before changing the page."
    );
  const top = r.rows.filter((v) => v.total).sort((a, b) => b.total! - a.total!)[0];
  return top
    ? "Start with " +
        top.path +
        " (" +
        fmt(top.total) +
        " views). Test one navigation change at a time and compare equivalent periods."
    : "Wait for a page to reach five views before asking for recommendations.";
}
export function overview(r: InsightReport, example=false) {
  if (!r.enabled) return "";
  const goal = r.rows.find((v) => v.path === r.goal);
  return (
    '<div class="iv-lead"><div><small>Views</small><b>' +
    fmt(r.total) +
    "</b></div><div><small>Previous</small><b>" +
    fmt(r.prior) +
    "</b></div><div><small>Change</small><b>" +
    change(r.total, r.prior) +
    "</b></div>" +
    (goal ? "<div><small>Goal views</small><b>" + fmt(goal.total) + "</b></div>" : "") +
    "</div>" +
    "<small>" +
    r.from +
    " to " +
    r.to +
    " UTC" +
    (r.priorFrom ? " compared with " + r.priorFrom + " to " + r.priorTo : ". No full prior period available.") +
    "</small>" +
    graph(r) +
    flow(r) +
    paths(r) +
    (r.breakdowns
      ? '<div class="iv-groups">' +
        groups("Traffic sources", r.sources) +
        groups("Devices", r.devices) +
        "</div><small>Estimated from request headers when enabled. Direct includes unknown sources.</small>"
      : "") +
    '<div class="iv-note"><b>What to check</b><p>' +
    esc(idea(r)) +
    "</p></div>" +
    (!example && r.rows.some((v) => v.total)
      ? '<small>Send selected totals, up to 12 eligible page names, visible groups and complete funnel totals to your model. Changes stay in preview.</small><div class="pair"><button type="button" class="btn" id="suggest">Suggest changes</button><button type="button" class="btn btn-primary" id="improve">Improve draft</button></div>'
      : "") +
    "<p><small>Repeated requests count. Views are not people or sales. Totals below five are hidden. A partial day or a change in coverage can affect comparisons.</small></p>"
  );
}
