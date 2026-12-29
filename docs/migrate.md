# Migrate an existing website

Start in a fresh Studio installation if you want to keep a separate project. Choose **Import site** below the message box in **Chat**. You can also start from **Browse templates → Migrate a site** on a fresh installation. A build edits that workspace's current draft. Finish other edits first.

![Studio showing Clone from URL and Import ZIP](/migrate-source.png)

## Choose a source

- **Clone from URL** reads a public HTTP or HTTPS page, up to four linked pages and two stylesheets from the resulting site. Use a clean URL without a login, query string or custom port. Studio checks redirects and resolves public addresses before connecting. It sends no browser session and runs no page scripts.
- **Import ZIP** accepts a static export or a project folder. For a CMS, export the public pages. For a JavaScript app, include the rendered HTML if possible. Studio can also read selected HTML-like template files, Markdown, CSS, editorial fields in JSON and published posts in WordPress XML.

Use sites you own or have permission to migrate. Strip passwords, keys, member records and private content first. The reader is selective and cannot identify all sensitive information. It inspects files in memory without extracting them to the app or running installers.

The ZIP limit is 16 MiB and 3,000 entries. Studio considers up to 32 supported text files, each up to 512 KiB and 4 MiB in total. Encrypted entries, links and unsafe paths are rejected. For a large site, start with the homepage, a representative detail page, navigation and the main stylesheet. Keep a second export for the next pass.

## Keep the original design and media

For the closest match, choose **Import ZIP** and keep the project folders intact. Include local images, fonts, icons, audio and video. Include the actual files for Git LFS objects. A URL import reads references only. Studio does not download remote assets or execute the project. For Astro, it recognises static page paths, common banner and navigation fields, FAQ text, utility classes and literal Tailwind colours, fonts and background images. A rendered export helps with dynamically generated content.

For faithful imports, review each route's title, description and Open Graph type. Studio recognises local share image paths in common HTML tags and literal Astro Layout and SEO fields, including a default image in Seo.astro. Select those files in Media. The agent is asked to use mapped assets, preserve existing journal pages and adapt canonical links to the target origin. Check the result with **SEO** on each important page. Verify structured data, social images and indexing settings separately. Dynamic expressions may need manual guidance. Studio does not run the old site's tracking scripts.

1. In **Review the source**, expand **Media**. Studio preselects files in `public/` and `static/`. When neither contains supported files it suggests common asset folders. Check every selection. Clear unused demos, personal photos and anything you cannot redistribute. Image metadata can include locations.
2. Choose **Match the original site closely** and **Review brief** to skip the interview. Look for missing text and assets. Go back to edit the reference or selection. For a redesign, leave the match option off and use the interview below.
3. Confirm **Build draft**. Studio reads the ZIP again, verifies the selected content, stages it before the agent edits views and saves the files under `/static/migrated/` in the same draft checkpoint as the generated views. Matching content can be reused. The agent gets the reviewed text and a mapping from filenames to local URLs. The upload is processed in memory. The migration prompt contains no media bytes. **Copy for another agent** only copies text.
4. Compare the preview on mobile and desktop. Check logos, icons, background crops, menus, responsive image variants, alt text and links. Review unused assets before publishing. All selected files can become public even if a page does not link to them.

Studio checks up to 256 candidate files and accepts up to 96 media files, with limits of 8 MiB per file and 16 MiB combined. Supported formats include PNG, JPEG, GIF, WebP, AVIF, ICO, a limited subset of SVG, WOFF, WOFF2, TTF, OTF, MP4, WebM, MP3, WAV and Ogg. Studio checks file signatures and rebuilds supported SVG shapes. Export complex or interactive SVGs as PNG if they are omitted. Re-encode large media or supply them separately.

### Review links and fonts

Expand **External links** to see up to 64 label and destination pairs. Uncheck any destinations you do not want in the brief, including private paths. Studio suggests simple HTTPS anchors with a text label. Links with credentials, ports, query strings or fragments are omitted. ZIP inspection makes no network requests. Check the final links in the draft. Removing a suggestion does not remove links from an existing project.

If a ZIP names Inter and has no matching local font file, **Media** can offer Studio's copy of Inter Latin. Keep it selected to use variable weights 100–900 without a remote font service. The draft includes the SIL license in `/static/migrated/Inter-OFL.txt`. Include your own licensed files for other scripts or typefaces.

### Set up a contact form

For projects with forms, **Contact notification email** is optional. Enter one address you control or leave the field empty to retain existing settings. The address goes into the reviewed brief, provider context, chat and generated code. Review the recipient and generated route before publishing. Never put SMTP credentials in the brief.

Studio asks the builder to validate and store the request locally, then call `require("aloha.mail").notify_contact("team@example.org")` once. The notice contains no visitor details. Check the saved row in the private data view. Preview and automated checks capture mail locally. On a published site, delivery requires working outgoing mail. A `logged_local` result means no message left Studio. A failed notification must leave the saved request intact.

Verify that each required dropdown starts on its original prompt and cannot submit an empty value. [Exercise a real choice](./quality.md#test-a-specific-journey) with synthetic data.

## Try the English demo

Download the [Riverfest example ZIP](/riverfest-example.zip) and choose **Import ZIP**. This portable HTML example uses fictional data and a different layout from the [five-prompt Riverfest film](videos.md#build-riverfest-from-scratch). Its script stays inactive during inspection. Ask for five interactive map locations and persistent crew calls in SQLite. In the draft, dispatch Team Nova to River Stage and reload to verify that the assignment survives.

## Decide what to rebuild

1. Inspect the text, paths, form hints and style samples. Remove anything that should stay private, including instructions embedded in source content. The editable reference holds up to 56,000 characters.
2. **Start interview** uses local questions by default. Enable **Grill me with AI** for one question at a time based on your earlier answers. Each model request includes the topic, the first 3,000 characters of your edited reference and the earlier exchanges. Account or API usage can incur charges. If the model is unavailable, the interview continues locally.
3. Decide who the site serves, which URLs matter, what the design should retain, how forms and access should work, and how to check the result. For instance, ask for an English event schedule where a visitor can filter by stage on a phone.
4. Review the exact brief. **Copy for another agent** lets you use it in an interactive agent, including a separately signed-in isolated guest. Paste into the agent's prompt input. Avoid pasting web content into a command shell.
5. To use Studio's configured builder, confirm and choose **Build draft**. The agent receives the brief and project context. Studio records the task in chat. If Instant Live was on, you explicitly switch to review mode. That setting remains in effect even if the build fails.

![Riverfest page text and the opt-in AI interview in the source review](/migrate-review.png)

## Follow a long build

The dialog shows the current phase and elapsed time for as long as the job runs. **Run in background** closes the dialog. Reopen **Import site** in the same tab to resume tracking when session storage is available. Studio retries brief outages automatically. **Check status** queries the same job without starting another model run. **Forget this request** clears the local tracking ID only. Check **History** before starting another import.

## Check the result

This is an assisted rebuild. A URL cannot recover server code, databases or password-protected screens. Exact layout depends on the available source and the builder. External media, backend integrations, user accounts and production records need separate work. Test with fictional data. Compare the draft at phone and desktop sizes, check important links and form submissions, then review the diff in History before publishing.
