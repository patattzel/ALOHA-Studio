# Migrate an existing website

Start in a fresh Studio installation if you want to keep a separate project. In the welcome dialog, select **Migrate a site** and launch. Studio opens a private blank workspace. In an existing workspace, choose **Migrate site** next to **Isolate**. A build edits that workspace's current draft. Finish other edits first.

![Studio showing Clone from URL and Import ZIP](/migrate-source.png)

## Choose a source

- **Clone from URL** reads a public HTTP or HTTPS page, up to four linked pages and two stylesheets from the resulting site. Use a clean URL without a login, query string or custom port. Studio checks redirects and resolves public addresses before connecting. It sends no browser session and runs no page scripts.
- **Import ZIP** accepts a static export or a project folder. For a CMS, export the public pages. For a JavaScript app, include the rendered HTML if possible. Studio can also read selected HTML-like template files, Markdown, CSS, editorial fields in JSON and published posts in WordPress XML.

Use sites you own or have permission to migrate. Strip passwords, keys, member records and private content first. The reader is selective and cannot identify all sensitive information. It inspects files in memory without extracting them to the app or running installers.

The ZIP limit is 16 MiB and 3,000 entries. Studio considers up to 32 supported files, each up to 512 KiB and 4 MiB in total. Encrypted entries, links and unsafe paths are rejected. For a large site, start with the homepage, a representative detail page, navigation and the main stylesheet. Keep a second export for the next pass.

## Try the English demo

Download the [Riverfest example ZIP](/riverfest-example.zip) and choose **Import ZIP**. This portable HTML example uses fictional data and a different layout from the [five-prompt Riverfest film](videos.md#build-riverfest-from-scratch). Its script stays inactive during inspection. Ask for five interactive map locations and persistent crew calls in SQLite. In the draft, dispatch Team Nova to River Stage and reload to verify that the assignment survives.

## Decide what to rebuild

1. Inspect the text, paths, form hints and style samples. Remove anything that should stay private, including instructions embedded in source content. The editable reference holds up to 24,000 characters.
2. **Start interview** uses local questions by default. Enable **Grill me with AI** for one question at a time based on your earlier answers. Each model request includes the topic, the first 3,000 characters of your edited reference and the earlier exchanges. Account or API usage can incur charges. If the model is unavailable, the interview continues locally.
3. Decide who the site serves, which URLs matter, what the design should retain, how forms and access should work, and how to check the result. For instance, ask for an English event schedule where a visitor can filter by stage on a phone.
4. Review the exact brief. **Copy for another agent** lets you use it in an interactive agent, including a separately signed-in isolated guest. Paste into the agent's prompt input. Avoid pasting web content into a command shell.
5. To use Studio's configured builder, confirm and choose **Build draft**. The agent receives the brief and project context. Studio records the task in chat. If Instant Live was on, you explicitly switch to review mode. That setting remains in effect even if the build fails.

![Riverfest page text and the opt-in AI interview in the source review](/migrate-review.png)

## Follow a long build

Studio tracks the original build while the agent works. If the connection drops, choose **Check status** to look up the same request. This does not start another model run. If you closed the dialog or see an HTTP 524 on an older version, check **History** and the preview before submitting again. The draft may already be ready.

## Check the result

This is an assisted rebuild. A URL cannot recover server code, databases or password-protected screens. Original media, backend integrations, user accounts and production records need separate work. Supply approved assets and test with fictional data. Compare the draft at phone and desktop sizes, check important links and form submissions, then review the diff in History before publishing.
