# Migrate an existing website

Can someone still submit a request from a phone after you move the site? Rebuild one page in a private draft and [check the result](#check-the-result). Your original site stays online.

<GuideMap name="migration" />

## Choose a source

Sign in as an administrator. Open **Workspace → Chat → Import site**. The import changes the current draft. Finish any edits and [back up an existing installation](operations.md#back-up-and-restore) first.

Starting fresh? Choose **Browse templates → Migrate a site → Only Me**, then **Next → Create & Launch**.

- **Clone from URL** for a few public pages. Enter a clean URL without a login, query or custom port.
- **Import ZIP** for a closer match. Include rendered pages, stylesheets, fonts and local media in their original folders.

Use only content you have permission to migrate. Remove databases, keys, passwords, private photos, contact lists and payment details **before uploading**. Studio cannot detect every secret.

Choose **Inspect source**. This step needs no AI account.

![Choose Clone from URL or Import ZIP in Studio](/migrate-source.png)

::: details What Studio can read

**URL** reads the public HTTP or HTTPS page, up to four linked pages and two stylesheets from the resulting site. Studio checks redirects and public addresses before connecting. It sends no browser session, executes no page scripts and reads remote media references without downloading the files.

**ZIP** accepts static exports and project folders. Studio can read selected HTML-like templates, Markdown, CSS, editorial JSON fields and published WordPress XML posts. Export public pages from a CMS. Include rendered HTML for JavaScript apps and replace Git LFS pointers with real files.

The ZIP limit is 32 MiB and 3,000 entries. Studio reads up to 32 supported text files, each up to 512 KiB and 4 MiB combined. It rejects encrypted entries, links and unsafe paths. Inspection runs in memory without extracting files to the app or running installers. For a large site, start with the homepage, one detail page, navigation and main stylesheet.
:::

### Try the English demo

Import the [Riverfest ZIP](/riverfest-example.zip). Ask for five interactive map locations and crew assignments stored in SQLite. Dispatch Team Nova to River Stage and reload. Is Nova still assigned?

This example uses fictional data and a different layout from the [five-prompt Riverfest film](videos.md#build-riverfest-from-scratch).

## Decide what to rebuild

1. In **Review the source**, check the text, [media](#keep-the-original-design-and-media) and [destinations](#review-links-and-fonts). Remove private details and instructions hidden in the source.
2. For a close copy, keep **Match the original site closely** selected on ZIP imports and choose **Review brief**. For a redesign, clear it and choose **Start interview**.
3. Read the brief and check the agent in **Settings → AI & budget**. Confirm and select **Build draft**. Studio shares the brief and project context with that agent and records the task in chat.

![Source review with close matching and Grill me with AI turned off](/migrate-review.png)

If **Instant Live** was active, confirming switches the site to **Safe Preview**. It stays there even if the build fails.

::: details Interview questions and provider access

The editable reference holds up to 68,000 characters. Specify the audience, important URLs, design, forms, access rules and a way to test each feature. Try “On a phone, let visitors filter the event schedule by stage.”

Questions run locally by default. **Grill me with AI** sends the topic, the first 3,000 characters of the edited reference and prior exchanges with each question. Charges may apply. Local questions resume if the model is unavailable.

**Copy for another agent** copies text only. Paste it into a trusted agent’s prompt input, including a separately signed-in isolated guest. Never paste imported web content into a shell.
:::

### Name a new project

If the current name is a placeholder, the approval screen can offer the public brand. Clear the checkbox to keep the placeholder. Check **Settings → Site → Site Name** afterwards.

::: details How Studio picks a name

After a successful administrator import, Studio reads one literal `og:site_name` from the checked layout. Custom names, ambiguous brands and dynamic templates stay unchanged. The name can affect default social previews and exports. The agent gets no settings access.
:::

## Check the result

Run **Workspace → Test draft → View report**. In Preview, try the same task on phone and desktop. [Add a browser journey](quality.md#test-a-specific-journey) to repeat it.

- **Pages** — open a deep link, navigate back, follow approved external links and try downloads. Compare titles, redirects and social previews.
- **Forms** — try invalid input, then submit once. Reload and [look for one saved row](#checking-forms-in-a-private-draft).
- **Media** — check crops, captions, fonts and playback. Upload a harmless sample, reload and check who can open it.
- **Access** — try protected pages and files signed out and signed in. Reconnect services separately with test credentials outside the brief.

The build does **not** move accounts, production records, visitor uploads or credentials. A public URL cannot recover server code or private screens. Review [database changes](#review-database-changes-before-publishing) and the version in **History** before publishing or moving a domain.

### Check the original structure

For a ZIP with an unchanged reference and close matching on, look for **PASS Migration comparison** and the expected route count. After an interview or reference edit, compare the pages yourself.

::: details Which differences can Studio catch?

Studio compares up to 16 recognised Astro routes and public HTML or PHP index pages. It reads rendered HTML with scripts disabled. It checks selected titles, JSON-LD blocks, indexing directives and form controls. A separate mobile check opens and closes recognised menus.

Check the source reference for breadcrumb labels, form fields, offscreen spam traps and public contact details. Studio extracts selected facts from literal JSON-LD and common Astro `JSON.stringify` bindings. Shared SEO components and breadcrumbs can contribute separate blocks to one route.

For supported patterns Studio can flag lost footer spacing, changed heading inheritance, offscreen field labels or order, missing horizontal scrolling on wide mobile tables and changes to the shape of `headline`, `image`, `about`, `areaServed` or `makesOffer`. Compare languages, unsupported templates, individual metadata values and visual details yourself.
:::

## Keep the original design and media

Expand **Media** before approving the brief. Clear unused demos, personal photos and anything you cannot redistribute. **Every selected file can become public**, even if no page links to it. Image metadata can contain locations.

::: details File selection, formats and limits

Studio preselects supported files in `public/` and `static/`. If neither contains supported files it suggests common asset folders. Go back to adjust the selection before building.

Studio checks up to 256 candidates and accepts up to 96 files, 8 MiB each and 16 MiB combined. Supported formats include PNG, JPEG, GIF, WebP, AVIF, ICO, a subset of SVG, WOFF, WOFF2, TTF, OTF, MP4, WebM, MP3, WAV and Ogg. Studio checks signatures and rebuilds supported SVG shapes. Export omitted SVGs as PNG and re-encode large files.

At build time Studio rereads the ZIP in memory, verifies the selection and stages it under `/static/migrated/` before the agent edits views. Files and views share a draft checkpoint. Matching content can be reused. The migration prompt includes a filename-to-URL map and reviewed text. It excludes media bytes.
:::

::: details Astro, Tailwind and sharing images

The reference lists layout hints in source order. Numbers show nesting depth. Text takes priority when space runs out. Studio recognises common Astro page paths, navigation, FAQs, banners, literal classes and simple boolean defaults.

A ZIP with a Tailwind configuration can offer **Studio/Tailwind.css** in **Media**. Studio builds this local Tailwind 3 stylesheet from recognised utilities and literal hex colours. Clear it to skip it. Repeated classes in source order help reconstruct forms and tables. Uploaded configuration, plugins and scripts never run. Compare dynamic styles, component overrides and responsive variants at matching widths.

Select local share images found in HTML or literal Astro Layout and SEO fields, including defaults in `Seo.astro`. The agent gets instructions to use mapped assets, keep journal pages and update canonical links. Use **SEO** to verify each route’s title, description, Open Graph type, social image, structured data and indexing. Check alt text and dynamic expressions yourself. Studio skips old tracking scripts.
:::

### Review links and fonts

Check **External links** and **Click-to-load player** separately. In Preview, choose **Load video** only if you agree to contact the provider. See [preview videos and admin approvals](design-system.md#preview-videos-and-admin-approvals).

::: details Destinations, video privacy and local fonts

Studio preselects up to 64 destinations. Review labels and targets, including footer links and downloads. ZIP inspection never visits them. Clearing a suggestion leaves existing project files unchanged. Studio recognises simple HTTPS links and some literal Astro addresses. It excludes credentials, custom ports, fragments and most queries.

Studio recognises selected SRF, YouTube and Vimeo formats. It requests a local poster and a widescreen load button, using YouTube’s privacy-enhanced player for recognised YouTube embeds. Check that the visitor site makes no external thumbnail, script or video request before the visitor acts.

If a ZIP names Inter without a local font, **Media** can offer Inter Latin in weights 100–900. The draft includes the SIL licence in `/static/migrated/Inter-OFL.txt`. Supply licensed files for other scripts or typefaces.
:::

### Preserve layout and protected content

Keep real codes, guest lists and banking details out of the archive. A private Studio site still needs its own access checks before you open it to visitors.

::: details Rehearse an access gate and review local CSS

For a recognised numeric gate on **Only Me**, select **Test a synthetic access code in this private draft**. The example appears in the brief, model context and chat. The initial check looks for a gate. With the test enabled and one recognised protected subpage, the browser also tries a wrong code, the example code and the linked page. Check other pages and media separately. Replace the example and review authentication before publication.

For supported HTML and PHP projects, review **Studio/Layout.css** in **Media**. Studio rebuilds selected presentation rules. It omits imports, scripts, URL declarations, attribute selectors and unsupported rules. Check font licences and missing backgrounds. Inspection runs no PHP or JavaScript. Rebuild dynamic services separately.
:::

## Set up a contact form

Leave **Contact notification email** empty to retain existing settings. If you supply an address, use one you control. It appears in the brief, provider context, chat and generated code. Never enter SMTP credentials.

### Checking forms in a private draft

Submit a fictional request. Check the redirect, then open **Data & Mail → Tables → Preview SQLite**. Confirm exactly one new row. On Cloudron, filter **Cloudron Mail → Mail Activity Log** by **Preview**. A `logged_local` entry means no message left Studio.

::: details Test delivery failures, spam controls and empty fields

With a recipient, Studio asks the builder to validate and save the request before sending a fixed notice without visitor details. Preview and automated checks capture mail locally. Verify a notification failure leaves the saved row intact. Check the recipient and route before publishing.

Compare labels, required fields, dropdown placeholders and consent. Studio preserves recognised timing fields and empty offscreen traps on their original form in order, omitting values from the brief. If there is a delay, submit immediately. The page should keep your input, wait out the delay and save once.

Local redirects should stay in private Preview behind HTTPS proxies. For nullable SQL fields use literal SQL `NULL` or `db.NULL`. Lua `nil` can leave an unbound placeholder.
:::

## Transfer application tables into a private preview

Give the agent the schema. Import fictional rows separately. **Never export customer records for the demo.** The exporter clears session IDs but keeps names, addresses and other field values.

::: details Export a sample database and rehearse the import

In a local Studio checkout, run Python 3 on a trusted SQLite database containing synthetic data only.

```sh
python3 scripts/export-tables.py sample.db events tips > aloha-schema.json
python3 scripts/export-tables.py sample.db events tips --with-sample-rows > sample-rows.json
```

1. Inspect and add only `aloha-schema.json` to the cleaned ZIP. The agent and chat see column names, types, keys and required fields. Keep the database, dumps and row file out.
2. As administrator open **Data & Mail → Tables → Preview SQLite** or **Data → Tables → Preview SQLite** on standalone. Under **Import tables into preview** select `sample-rows.json`. Preview stays private even on a public site. Draft code and tools can read these rows.
3. Choose **Check tables**. Studio rehearses the import and rolls back. Compare columns, new rows and identical rows. **Import into preview** repeats validation, commits and checks every value. Run **Check tables** again. Expect zero new rows.
4. Open the first changed table. Compare counts, types and primary keys. Find a record and its related rows. Try the feature in Preview and refresh the table.

The importer uses no model. It creates missing tables, requires matching existing schemas and skips previously imported identical rows. Conflicting values, duplicate input keys, wrong types or missing references cancel the transaction.
:::

::: details Supported table format

Version 1 JSON supports 16 simple tables, 64 columns per table, 5,000 total rows and 4 MiB. It preserves TEXT, safe INTEGER, finite REAL, null, empty strings, a single primary key and simple references to included primary keys.

Plan a separate migration for triggers, composite keys and custom indexes. This flow excludes SQL scripts, credentials, accounts, attachments and production data.
:::

### Inspect preview and live tables

Administrators can switch databases under **Data & Mail → Tables**. **Preview SQLite** holds persistent draft records. **Live SQLite** or **Live PostgreSQL** shows the published app’s database. **Live edits and CSV imports take effect immediately, even on hold.**

::: details Find a row, edit a field or exchange CSV files

Editors and viewers cannot browse, export or edit records. On standalone use **Data → Tables**. Under **Site Users** choose **Preview** or **Live** for app accounts. Test with fictional accounts. Manage Studio permissions under **Settings → Team & access**.

Counts cover visible application tables only. **Only Me** opens Preview first when draft tables exist. Live PostgreSQL can be empty before first publication. An unavailable database shows a separate message. Open the draft and refresh if needed. Studio never substitutes Live for an unavailable Preview. Replacing preview data from live SQLite can erase test rows.

- Combine a search across visible fields with an exact column value. Choose **Search** or **Clear**. **Previous** and **Next** move through 100 rows.
- Use **Add Row** to insert. Editing or deleting requires a single visible primary key or an available SQLite row ID. Generated and protected fields stay read-only. **No value** stores SQL `NULL` instead of an empty string.
- **Import CSV** accepts a unique header and up to 10,000 rows in 4 MiB. Match writable columns and include required values. **Export CSV** covers the whole table up to 10,000 rows, including records outside the current page and search. It excludes protected and generated columns.

Studio hides internal tables and masks common credential and binary fields. Other private values may remain. Store exports securely and keep them out of chats and ZIPs.
:::

### Review database changes before publishing

In **Safe Preview**, back up the site and run **Test draft**. Choose **Publish** to [rehearse the migration](architecture.md#which-copy-did-i-just-test). A successful SQLite draft alone cannot verify PostgreSQL.

Under **Copy preview rows to Live**, select only records you want to publish. For an event, copy the sessions and leave test registrations unchecked. Confirm **Publish**, then check counts and keys under **Tables → Live**.

**Starter rows** are records the app creates when it sets up a new table. A selected Preview row replaces the starter row with the same key or adds a new row if the key is missing. Unselected starter rows stay. This step never overwrites existing Live tables.

::: details What can block publication or copying?

Review new tables and columns. Dropped tables or columns and changes to types, primary keys or nullability can block publication. Resolve risks, retest and repeat the review if the plan changes.

Selections start empty. Expand each eligible new table and compare keys and labels with Preview. Include referenced rows. Initial copying requires matching columns and a single primary key. Limits are 500 rows per table, 2,000 total, 64 columns per table and 4 MiB. Restricted fields or unsupported values can exclude a table. Read the reason under its name. Use Live tools for later imports into existing tables. Automatic publishing has no interactive selection.

The agent’s schema context excludes row values. Screenshots, attachments, code and prompts may expose records. Keep private data out of test pages and requests.
:::

## Follow a long build

Choose **Run in background**. Reopen **Import site** in the same tab and choose **Check status** to follow the same job. **Forget this request** only clears local tracking. Check **History** before starting another import.

::: details Progress, terminal output and retries

Studio shows elapsed time, current phase and repair reasons and attempts. It retries brief outages. Resuming in the same tab requires session storage.

**Live terminal (UTC)** in the dialog or above chat shows up to 80 activity changes until the run ends. ACP providers may show tools, entrypoints, plans and completion. Other providers may show only stages. The buffer omits arguments, raw output and model thoughts. Use **Terminal** for your own commands.
:::

## When an import fails

Choose **Open preview → View report**. Repair the draft in chat or the editor and run **Test draft**. Save or resolve unfinished work before importing again.

::: details Which drafts are kept?

After a repairable release failure on a clean workspace in Safe Preview, Studio keeps the checked files unpublished. Live and the project name stay unchanged. A History entry appears only after checks pass.

Studio cannot retain an unverified build after a rejected safety check, interrupted generation or changed test definitions. It leaves concurrent edits alone.
:::

### When the agent leaves the starter unchanged

Check the account connection. On a clean draft, if only supplied media changed, Studio stops before repairs or a save. Resolve any earlier unfinished draft before retrying.

::: details Antigravity turns and incomplete edits

For an unchanged close-match ZIP with at least four recognised public routes, Antigravity builds the shared layout, then individual pages. Forms get separate turns for server handling, browser behaviour, Lua tests, SQL tests and journeys. Nine pages take 15 turns with forms or 12 without. Allow extra reviews and repairs under **Settings → Tools → Project memory & limits**. Detected gates use one combined task.

Studio checks routes on a disposable worker before Firefox. Browser issues are grouped by route and width. Studio can retry incomplete edits within the repair allowance. Activity records the filename and available error category without including file contents. Repeated failures prompt a review of the shared layout and handler.

Antigravity uses project file tools in chat. Use **Terminal** for interactive commands and the Preview route field to inspect imported pages.
:::
