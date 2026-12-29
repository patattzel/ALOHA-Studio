# Research and Insights

Open **Chat** as a Studio administrator. Choose **Research** or start a message such as

> Research the history of violin making in Cremona. Compare the sources, explain disagreements and write a short blog article in English.

Studio recognises common English and German requests. Check the proposed task before sending. Open Research directly for other languages. A normal coding request still goes to the workspace agent.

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

Counting starts **off**. Enter fixed, public paths such as `/` and `/workshops` and choose **Start counting**. Use only non-sensitive pages. Avoid names, identifiers, private sections and paths that reveal sensitive interests.

Studio counts successful public HTML requests at the server. It excludes previews, private sites, common account routes, known bot patterns, prefetches, HTMX requests and requests carrying Do Not Track or Global Privacy Control. Repeated loads count again. Browser caches and unrecognised bots can affect the numbers.

Insights stores daily totals per selected path for 30 UTC calendar days. It sets no tracking cookie, adds no script and stores no visitor ID, IP address, query string, user agent or referrer in the counter. Separate reverse proxy logs, hosting logs, backups and tools added by the site owner have their own policies. Removing a path clears its active counts. Remove all paths and save to switch off.

Totals below five are hidden per time window. **Suggest changes** sends eligible aggregate data to the configured model for ideas in Chat. **Improve draft** asks the workspace agent for one checked improvement. Each action is explicit. Results and drafts follow normal Studio history retention. Only request analysis if you are comfortable sharing those aggregates and normal task context with your provider.

Compare the last seven UTC days including today with the prior seven. Count changes can guide a navigation or content experiment. They cannot identify visitors, show individual journeys, prove causes or measure conversion rates.

