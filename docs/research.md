# Research and Insights

As an administrator, open **Workspace → Chat → Research**. Choose **Research in Chat** for a sourced report or **Blog draft** for an article. You can also start with a message such as

> Research the history of violin making in Cremona. Compare the sources, explain disagreements and write a short blog article in English.

Studio recognises common English and German requests. Check the proposed task, language and sources before choosing **Start research**. Open Research directly for other languages. A normal coding request still goes to the workspace agent.

## Choose the evidence

Review the **public search terms**. The default search uses Wikipedia in the selected language. It needs no key and covers a limited collection. For broader web results an operator can set `ALOHA_SEARXNG_URL` to a public HTTPS SearXNG origin with JSON search enabled, or `ALOHA_BRAVE_SEARCH_KEY` to use Brave Search. SearXNG takes precedence. Set these in the Studio service environment before startup. Never put keys in Chat. A private network destination is blocked.

Add up to six public HTTPS URLs, one per line. Clear the search field to use only those links. Direct links take priority. Studio reads at most six candidates, drops identical extracts and shows which sources the writer used. Use dated primary material. Reported access dates tell you when Studio read a page. They do not establish when the author wrote it.

Studio reads HTML, plain text and the first 16 pages of text PDFs up to 3.2 MB. Check charts, split columns and numbers against the original. Scans need OCR elsewhere. For a sparse page you can opt into offline Firefox rendering of inline scripts. Remote scripts, additional data requests, login walls and interactive sites may require a public alternative. Source excerpts are bounded. The selected model receives the brief, excerpts and limited project context. A search engine receives the search terms and source hosts see requests from the server. Use public material only.

## Report or article

**Research in Chat** gives a report with citations without editing the project. **Blog draft** adds a page to the project and runs the usual checkpoint checks. **Preview article** opens the result. Inspect the citations, title, cover and mobile layout. Open [SEO](./design-system.md#check-search-and-sharing) for the search and social preview.

The writer returns structured text in a separate request. Studio checks citation numbers against the pages retrieved, escapes the content and creates the links itself. This checks that a cited source exists in the results. A person still needs to verify relevance, dates, attribution and accuracy. Get qualified review for medical and other high-stakes topics. The notes and evidence gaps stay in Studio.

With Antigravity, the writing step can continue while the model is active. Ten minutes of inactivity end that step without saving an article. Screenshot reviews have a separate time budget.

If the writer returns invalid JSON, no change is saved. Try a shorter request or fewer sources. Check the account settings only if Studio reports an account problem. PDF labels are estimated from the first page. Verify the title against the original document.

The journal uses the project's stylesheets and has its own paths.

| File | Purpose |
| --- | --- |
| `/static/journal/index.html` | Blog index with links to the posts |
| `/static/journal/<slug>.html` | Article, category, tags, byline, dates, BlogPosting metadata and references |
| `/static/journal/<slug>.png` | Locally generated title artwork, 1200 × 630 |
| `/static/journal/sitemap.xml` | Sitemap for this journal |

The site name is the default byline. When the name is still the starter placeholder, Studio uses the host name. Check it and the draft date before publishing. Ask Chat to add the journal index to your navigation and include its sitemap in your site's sitemap index if needed. The journal is separate from any existing CMS. Leave its generated archive data intact. Like every site change, it becomes visible with the next publication of the draft. Check pending work before another automatically published edit.

## Repeat a task

Choose **Weekly** or **Monthly** with a day and UTC hour. Scheduling saves the task without running it immediately. Monthly dates run from 1 to 28. Up to eight schedules are stored on the server. They run one at a time while Studio is available. A missed interval is picked up once. Check Chat and the task list for results. **Stop schedule** removes future runs. An already running request can finish.

Scheduled articles stay in the draft and skip previously cited material when all selected source hashes are unchanged. Text changes can be cosmetic. **Review journal sources** revisits up to 36 distinct references from recent journal posts and reports unavailable or changed text. Review the affected claims before asking Chat to revise them. This check does not use model quota. Other scheduled tasks may use the selected provider's quota.

## Agent tools

Connected CLI agents can call `aloha-agent research "violin making" en` or use the **research** tool via the local `aloha-agent mcp` stdio bridge. The tool returns untrusted excerpts. The Chat writer uses a connected Google, ChatGPT or Claude account or the configured text model through Studio's provider proxy. A CLI-only setup without a supported account needs a model provider for Chat research. The isolated guest's destination list stays unchanged.

## Insights

Open **Workspace → Chat → Insights**. Editors and viewers can read the dashboard. Administrators can change settings and request AI suggestions. Counting starts **off**. Under **Set up Insights**, review coverage and exclusions before choosing **Start counting**. The counters stay on your server.

Choose **Explore sample data** to try a 90-day example, including a funnel and custom date filters. Studio builds a separate in-memory report. It does not read visitor counters, save settings, enable collection or send examples to an agent. Select **Back to my site** to return.

### Choose coverage

**Whole public site** counts eligible pages without requiring a list. Enter exclusions one per line. Use `/thanks` for an exact path and `/team/*` for a section including its root. Exclude pages about sensitive subjects, personal profiles, search, payment and personalised pages before starting. Choose **Selected paths only** for sites that need a strict allowlist. Upgrades keep existing selections and the existing 30-day retention period.

Only successful public HTML requests count. Preview pages, access-controlled sites, recognised sensitive paths, likely identifiers, nonstandard paths, pages marked noindex, requests with authorisation headers, common bots, prefetches, HTMX requests, Do Not Track and Global Privacy Control are excluded. Caching and bots can skew counts. A reload counts again. The server labels literal public routes in the published app.lua, static journal articles, explicit goal and funnel paths and selected paths. Eligible unrecognised routes share **Other public pages**. This avoids recording arbitrary names from requested URLs. There are up to 512 automatic labels.

### Read the dashboard

Select **Period** and **Page**. Choose 7, 30, 90 or 365 days, **All retained history**, or **Custom dates** with inclusive UTC dates. The dashboard clips presets to available history. It compares the same number of preceding days only when available. Today is incomplete. Hover, tap or use the arrow keys on the chart. For long ranges, one bar covers several days.

- **Views** counts page loads. A **goal** is a page you want readers to reach. Loading a thank-you page does not prove a purchase.
- **Traffic sources** and **Devices** are optional coarse classifications from request headers. No referrer address, raw user agent, search term or campaign parameter is kept in Insights. Missing referrers appear under direct or unknown.
- **Funnels** are optional. Enter one sequence per line, for example `/ > /workshops > /contact`. Define up to five funnels of two to six distinct, included pages. Use All pages to see them. Each step counts once per browser tab in order. Reloads do not repeat a step. Other pages in between are allowed. A step reached next week falls into next week's totals. Comparing step counts does not establish how many distinct people completed a journey.

If the workshop step has 120 views and the contact step has 36, inspect the link text and position on mobile. Change one thing and compare equivalent periods. Traffic mix and promotions may also affect the result.

### Storage and privacy

Daily counters live in Studio's SQLite database. Choose **Keep daily totals** for 30, 90, 180 or 365 UTC days, or **No expiry**. This is independent of the display range. The default is 30. Shortening retention removes older totals. Removing paths, breakdowns or funnels erases their active counts. New exclusions also clear the unlabelled group because it cannot be split retrospectively. Choose **Stop and erase counts** to clear all counters. Backups, hosting logs and chat history have their own retention policies.

Page counts alone require no browser storage. Insights stores no visitor identifier, IP, query string or individual request log. With funnels enabled, a script remembers the next step for each configured funnel in tab session storage. On a matching step, it sends a shared funnel key and step number to the same site without credentials or referrer. There is no unique tab or user key. Browser restrictions, copied tabs, script blockers and synthetic submissions can affect the result. Review your notice and consent requirements before enabling this option. Disabling it stops new measurements. Previously opened tabs can retain local progress until closed.

Counts below five are hidden per group and window. This is a display threshold. Overlapping date ranges may still reveal small differences. Grant Studio access only to people who may see these totals.

### Ask the agent

**Suggest changes** requests experiments in Chat. **Improve draft** requests one reversible change in preview. These explicit actions send aggregate totals for the selected dates, up to twelve eligible page names, visible categories and fully visible funnel results to your chosen model. No step sequence is sent for a single-page filter. Normal task context and provider policies apply.

For privacy notices, the writing agent receives configuration facts separately, without traffic figures or a list of exclusions. It can distinguish disabled, private and public counting, retention, device and source groups, tab storage and optional model analysis. New isolated agent helpers receive the settings at launch. Start a fresh session after changes. Review the notice before publishing. Studio does not automatically rewrite your legal pages. Check forms, hosting, backups, embedded media and external scripts separately.
