# Your first app

Can a volunteer book a shift on a phone? Try it with a private planner. You’ll need a fresh [Studio installation](install.md) and an administrator login at `/_studio/`. You can leave AI disconnected.

<GuideMap name="first" />

<Film id="tour" title="From an empty workspace to a volunteer planner" />

Already have a site? [Start with a URL or ZIP](migrate.md).

## 1. Create the site

1. Open **Workspace → Chat → Browse templates**. If you’re in **Setup**, choose **Continue without AI** on the Account step.
2. Name the site **Cedar Street Club**. Choose **Volunteer Club Schedule** and leave the optional request empty.
3. Choose **Only Me → Next**. Check the audience before **Create & Launch**. The starter goes live for that audience immediately.

Look for **Volunteer Shift Planner** in Preview. On a phone, tap **Preview** to switch from Chat.

## 2. Try a change

Make the heading easier to recognise.

1. In **Settings → Site → Publishing mode**, choose **Safe Preview → Publish**. This keeps edits in the draft until you publish.
2. Return to **Workspace**. Choose **Edit text** in Preview and select **Volunteer Shift Planner**.
3. Type **Cedar Street Club shifts** and choose **Save text**. Wait for the checks to finish. If you’ve connected an AI account, these can include a screenshot review.

::: details What if I use Instant Live?
An administrator’s changes can go live as soon as checks pass. Editors’ changes stay in Preview. To keep a particular version online, choose **History → Hold live version**. Changing the audience leaves the publishing mode unchanged.
:::

## 3. Check the draft

Switch Preview to phone width. Find an open shift and choose **Sign Up for Shift**. Enter **Samira Patel** and `samira@example.org`, then choose **Confirm Signup**. Does the name appear under that shift after a reload?

Use fictional details. Preview has its own database and uploads.

Choose **Test draft → View report**. On a phone, start in **Tests**. Review the desktop and phone results. Try tapping any controls flagged as small. Open **SEO** to [check how the page looks when shared](./design-system.md#check-search-and-sharing).

## 4. Publish deliberately

1. In **History**, check the latest version and choose **Publish** when ready.
2. If **Review database changes** appears, [check the tables and rows](migrate.md#review-database-changes-before-publishing). Leave test registrations unchecked.
3. Find **Live site** in **Settings → Site**. Open that address in a private window. With **Only Me**, a signed-out visitor should be denied access.

Publishing leaves your audience unchanged. Keep a [separate backup](operations.md#back-up-and-restore).

## Try an AI edit

If you want to change how a shift works, connect an account and ask in Chat.

> Keep full shifts visible. Explain why they can’t be booked.

Compare a full shift with an available one. Try a follow-up such as “Move that explanation beside the date.”

**Keep secrets out of Chat and attachments.** Other Studio users can see the conversation. The agent receives the material you send and may use it in the site.

::: details Connect an account or a custom provider
Choose **Connect an AI account** or **Settings → AI & budget → AI account**. Select a provider, choose **Sign in** or **Install & sign in**, follow the prompts and choose **Use account**.

For an OpenAI-compatible custom host, set the endpoint and verify its address before sending a prompt. If it requires authentication, set `CUSTOM_API_KEY`, including when upgrading. Reserve `OPENAI_API_KEY` for OpenAI. Keep keys out of project files.

Selecting an example or an element prepares a message. Remove any unwanted selection before sending. For follow-ups in the same tab with the same provider and adapter, Studio can send up to four recent project messages.
:::

### Attach design references

Use the paperclip, drop files into Chat or paste a screenshot. Filenames appear in the shared conversation. Use **×** to remove a file before sending.

::: details What reaches the agent?
Try a timetable screenshot and a short colour brief. Ask “Use the spacing in the screenshot and the colours in the brief. Keep the shift times unchanged.”

- Choose up to five files totalling 8 MiB. The browser prepares up to 20,000 characters of UTF-8 text and about 1 MiB of binary data.
- A vision-capable agent can use up to six JPEG previews, each up to 1,200 pixels on the long edge.
- For unlocked PDFs, Studio sends images of the first three pages and selectable text from the first twelve. Export specific pages for a longer document.
- Text can include Markdown, CSV, JSON and code. Other binary files need a command-line adapter with file access. Studio supplies temporary paths. For agy, ACP and direct API models, export PDF or text first. Use **Import site** for a ZIP.

Reloading clears unsent attachments. Attach a file again if a later request needs the original.
:::

### Follow the work

Wait for a saved version before checking the result. If the connection drops, choose **Check status** or reload the same tab. Check **History** before sending the task again.

::: details Approvals, elapsed time and interrupted work
For **Waiting for approval**, an administrator can review the action and choose **Approve** or **Reject**.

Chat shows the current phase, elapsed time and any steps the agent reports. After three completed runs, it shows the median time for up to ten recent runs with that adapter, provider and model.

Agy and other ACP chat agents can continue while reporting activity. After ten minutes of silence, Studio checks edits that started in a clean workspace. Passing changes become an unfinished draft even in Instant Live. Review it before publishing. Failed checks block saving. Background reviews and other command-line agents have separate limits.
:::

### Small changes with agy

Use **Pick Element** on a heading and ask “Change this heading to Volunteer desk.”

::: details How Studio limits a small edit
You can also name a file. Try “Match the footer colour in views/index.etlua to this screenshot.”

For one clear target in a small template or stylesheet, Studio can send Antigravity numbered lines and references from a clean workspace. It checks the proposed replacement before saving under your publishing setting. **Show steps** breaks down setup, response and checks. This shorter path omits past timing estimates.

Larger or ambiguous tasks use the regular workspace. You can request a “full workspace” edit explicitly. If the agent needs more context, Studio starts a regular run and counts the extra call against your daily limit. Invalid replies or conflicting edits stop the proposal. Inspect the draft before retrying.
:::

### Optional terminal

As an administrator, open **Terminal → [Isolate](isolated-agents.md)** to work on a copy. Sign in there and review the changes before **Apply to draft**.

::: details Other ways to use the terminal
- [Offline Linux](offline.md) lets you inspect the files in `/work` without an account. Changes disappear on exit.
- Use **Connected shell** only for trusted work. It can edit files directly and use the site’s AI accounts. Keep secrets out of commands and pasted output.

Collapsing the terminal keeps the session open. Tap **Chat** on a phone to return to messages. If browser storage is blocked, keep the tab open and check the active session after reloading.
:::
