# Research and Insights

> When did violin making begin in Cremona? Compare two accounts and explain why their dates differ.

As an administrator, open **Workspace → Chat → Research** and paste the question. Choose **Research in Chat** for a report or **Blog draft** for a new page.

<GuideMap name="research" />

Looking for page views? [Try Insights with sample data](#insights).

## Choose the evidence

1. Pick a language and check **Public search terms**.
2. Add up to six public HTTPS links, one per line. Clear the search terms to use only your links.
3. Choose **Start research** for a report or **Research and draft** for an article.

Use public material only. The search engine sees the terms. Source sites see requests from your server. Your model receives the brief, excerpts and limited project context.

::: details Search engines and supported sources

Studio recognises common English and German requests in Chat. Open Research directly to choose another language. Coding tasks go to the workspace agent.

Wikipedia is the default search and needs no key. For broader coverage, an operator can set these service variables before startup. Keep keys out of Chat.

| Variable | Purpose |
| --- | --- |
| `ALOHA_SEARXNG_URL` | Public HTTPS SearXNG origin with JSON search enabled. Takes priority |
| `ALOHA_BRAVE_SEARCH_KEY` | Brave Search key |

Private network destinations are blocked. Direct links come first. Studio reads up to six candidates, removes duplicate excerpts and lists the sources used.

- Studio reads HTML, plain text and the first 16 pages of text PDFs up to 3.2 MB. Verify titles, columns, charts and figures in the original. Scans need separate OCR.
- For sparse pages, try **Render inline scripts offline**. Firefox cannot fetch remote scripts or more data. Use a public alternative for sites that require a login or interaction.
:::

## Report or article

Open each citation. Does the source support the claim? Check the author and publication date. An access date tells you when Studio read the page.

**Research in Chat** leaves the project unchanged. For a **Blog draft**, choose **Preview article**. Check the byline, date, references, phone layout and [SEO preview](design-system.md#check-search-and-sharing). The next publication can include the article.

::: details What Studio checks and what you need to verify

Studio checks citation numbers against retrieved pages, escapes the writer’s text and builds links. You still need to check relevance, attribution and accuracy. Get qualified review for high-stakes topics. Notes and evidence gaps stay in Studio.

Invalid JSON leaves the project unchanged. Try fewer sources or a shorter request. Antigravity stops writing after ten minutes without activity. Screenshot review has a separate time limit.
:::

::: details Journal files and navigation

The journal uses your stylesheets and stays separate from an existing CMS. Keep its generated archive intact.

| Path | Contents |
| --- | --- |
| `/static/journal/index.html` | Post list |
| `/static/journal/<slug>.html` | Article, category, tags, byline, dates, BlogPosting metadata and references |
| `/static/journal/<slug>.png` | Local 1200 × 630 title image |
| `/static/journal/sitemap.xml` | Journal sitemap |

The default byline is the site name, or the host if the name is still a placeholder. Ask Chat to link the journal from your navigation and include its sitemap in your sitemap index. Check pending articles before another edit publishes automatically.
:::

## Repeat a task

Choose **Weekly** or **Monthly**, a day and a UTC hour. Select **Schedule**. The first run waits for that time. Find results in Chat. **Stop schedule** cancels future runs.

::: details Limits and source checks

Studio stores up to eight schedules. Monthly dates run from 1 to 28. Tasks run one at a time while Studio is available. A missed interval runs once. A task already in progress can finish after cancellation.

Scheduled articles stay in the draft. Studio skips previously cited material if all selected source hashes match. Even a cosmetic change can alter a hash.

**Review journal sources → Check sources** checks up to 36 distinct recent references for unavailable or changed text without using model quota. Verify affected claims before asking for revisions. Other scheduled tasks can consume provider quota.
:::

## Agent tools

::: details Use a connected CLI or local MCP

Run `aloha-agent research "violin making" en` or use the `research` tool through the local `aloha-agent mcp` stdio bridge. Treat excerpts as untrusted.

Chat research needs a connected Google, ChatGPT or Claude account or a configured text model through Studio’s provider proxy. A CLI alone may be insufficient. Isolated guests keep their existing network restrictions.
:::

## Insights

How many readers reach your contact page? Open **Workspace → Chat → Insights → Explore sample data**. Try a 90-day example, then select **Back to my site**.

The example stays in memory. It leaves counting unchanged, reads no visitor totals, saves no settings and sends nothing to an agent.

### Choose coverage

Counting starts **off**. Editors and viewers can read the dashboard. Administrators control collection and AI requests.

Under **Set up Insights**, choose **Selected paths only** for a short list. For **Whole public site**, exclude sensitive pages first. Use `/thanks` for one page or `/team/*` for a section including its root. Then choose **Start counting**.

::: details What counts as a view?

Only successful public HTML requests qualify. Exclude personal profiles, search, payment, personalised pages and sensitive topics yourself.

Studio skips Preview, restricted sites, known sensitive paths, likely identifiers, nonstandard paths, `noindex` pages, authorisation headers, common bots, prefetches, HTMX requests, Do Not Track and Global Privacy Control. Reloads count again. Bots and caching can skew totals.

Studio labels literal routes from the published `app.lua`, journal articles, selected paths, goals and funnels. It supports up to 512 automatic labels. Other eligible routes share **Other public pages** to avoid recording arbitrary URL names. Upgrades preserve existing selections and retention.
:::

### Read the dashboard

Set **Period** and **Page**. If workshops get 120 views and contact gets 36, try moving the contact link higher on mobile. Compare similar periods. Views count loads, so you cannot infer how many people made the trip.

::: details Dates, goals, sources and devices

Choose 7, 30, 90 or 365 days, **All retained history** or **Custom dates**. Dates include both endpoints in UTC. Today is incomplete. Presets stop at the oldest available day. Comparison requires an equally long preceding period. Hover, tap or use the arrow keys. Long ranges group days.

A goal counts visits to a page. A visit to a thank-you page cannot prove a purchase. Optional **Traffic sources** and **Devices** use broad header categories. Insights keeps no referrer address, raw user agent, search term or campaign parameter. Missing referrers appear as direct or unknown.
:::

::: details Follow a sequence with funnels

Enter one sequence per line, such as `/ > /workshops > /contact`. Define up to five funnels with two to six distinct included pages each. Select **All pages** to see them.

Each step counts once per browser tab in order. Reloads do not repeat a step. Other pages can come between steps. A step reached next week counts next week.

Funnels use tab session storage. Review your notice and consent requirements before enabling them. The script keeps the next step in the tab and sends a shared funnel key and step number to the same site without credentials or referrer. It creates no unique tab or visitor key. Copied tabs, blockers, browser restrictions and synthetic requests can affect results. Disabling funnels stops measurement. Open tabs may retain progress until closed.
:::

### Storage and privacy

Daily totals stay in Studio’s SQLite database for 30 days by default. Page counts alone need no browser storage. Insights keeps no visitor ID, IP address, query string or individual request log.

**Shortening retention deletes older totals.** Use **Stop and erase counts** to clear all counters.

::: details Retention, deletion and small groups

**Keep daily totals** offers 30, 90, 180 or 365 UTC days or **No expiry**. Changing the display period leaves retention alone.

Removing paths, breakdowns or funnels erases their active counts. New exclusions clear the unlabelled group because past views cannot be split. Backups, hosting logs and chat history have separate retention policies.

Groups with fewer than five counts per window are hidden. Overlapping date ranges can reveal small differences. Restrict Studio access accordingly.
:::

### Ask the agent

**Suggest changes** proposes experiments in Chat. **Improve draft** requests one reversible edit in Preview. Both share selected totals with your model.

::: details Which information leaves Studio?

These actions send selected date totals, up to 12 eligible page names, visible categories and fully visible funnel results. Single-page filters omit the step sequence. Normal project context and provider policies apply.

For privacy notices, the writer separately receives settings without traffic totals or an exclusion list. It can see counting status, coverage, retention, device and source groups, tab storage and optional model analysis. Start a fresh isolated session after changes.

Studio leaves legal pages unchanged until you request edits. Review notices before publishing. Check forms, hosting, backups, embedded media and external scripts separately.
:::
