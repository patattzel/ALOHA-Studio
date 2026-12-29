# Your first app

[Install Studio](install.md) and open `/_studio/`. Start with a volunteer shift planner for a fictional club. This exercise uses a starter and sample data. You can try the preview without sending a prompt to an AI service.

<Film id="tour" title="From an empty workspace to a volunteer planner · 24 s" />

Already have a website? [Migrate a URL or ZIP](migrate.md) and decide what to rebuild with the agent.

## 1. Create the site

Studio opens in **Chat**. On a fresh site, select **Browse templates**. Leave the optional idea empty to try the starter without a provider. Choose **Volunteer Club Schedule**, name the site **Cedar Street Club** and review who can visit it. Use **Public** only on a private test server or when the site is ready for everyone. **Create & Launch** makes the initial site available to the audience you selected.

## 2. Try a change

Use Safe Preview while you learn. If automatic publishing is active, choose **Hold live version** in **History** first. Try the shift filters and open the registration form. Use fictional names. Preview has its own database and uploads.

On desktop the draft appears beside Chat. On a phone tap **Preview** and return with **Chat**. Choose **Connect an AI account** or configure a provider in **Site & Access**. Typing an example or selecting an element from the preview prepares a message. You can remove the selection before sending.

For an OpenAI-compatible custom host, set the endpoint explicitly. If it requires authentication, configure a separate `CUSTOM_API_KEY` for that provider. `OPENAI_API_KEY` is reserved for OpenAI. When upgrading a custom endpoint, set the dedicated key and verify the destination before sending a prompt. Keep provider keys out of Chat and project files.

For a quick correction, choose **Edit text** in Preview, select a unique static heading or paragraph and choose **Save text**. This saves a checked draft without using a model. Open **SEO** to [inspect the title, description and social preview](./design-system.md#check-search-and-sharing).

Read the line below the message box. **Safe Preview** keeps changes in the draft until you publish. **Instant Live** publishes successful changes after checks unless you have held the live version. Changing the audience leaves the publishing setting alone. Try sending this request in Chat.

> Mark full shifts with the word “Full”. Keep the shift visible and explain why it cannot be booked.

Try a full shift and an available one. Follow up with “Keep that label, but move it beside the date.” Studio can send up to four recent project messages for follow-ups in the same tab with the same provider and adapter. The conversation is shared with other Studio users. Keep secrets out of messages.

If the connection drops, use **Check status**. Studio looks up the same task. Reloading the same tab can also resume tracking. Check **History** before sending a task again.

### Attach design references

Click the paperclip, drop files on the message box or paste a screenshot. Try a PNG of a timetable and a text file with the club colours. Ask “Use the spacing in the screenshot and the colours from the brief. Keep the shift times unchanged.” Select **×** to remove a file. Studio prepares references in the browser and sends them with your message. Reloading clears unsent attachments.

- Select up to five files totalling 8 MiB. The prepared message allows 20,000 characters of UTF-8 text and about 1 MiB of binary data.
- Studio sends up to six still images as JPEG previews, up to 1,200 pixels on the long edge. Use a vision-capable agent.
- For unlocked PDFs, Studio includes pictures of the first three pages and selectable text from the first twelve. Export specific pages to share a longer document.
- Text includes Markdown, CSV, JSON and code. Other binary formats require a command-line adapter with file access. Studio provides temporary paths for those agents. For agy, ACP and direct API models, export binary documents to PDF or text first. Use **Import site** to migrate a ZIP.

Filenames appear in the shared conversation. The agent receives the prepared content for this request, and it may quote or incorporate that content into the site. Attach the reference again if a later request needs the original. Never send secrets.

### Follow the work

Chat shows the current phase and elapsed time. A plan counter appears when the agent reports steps. After three completed requests with the same adapter, provider and model label, Studio shows the median duration of up to ten recent runs. This is a guide. Larger changes can take longer.

The preview may change before the agent finishes. Wait for a saved version and check the result. Agy and other ACP chat agents can continue while reporting activity. If an agent stops reporting for ten minutes, Studio checks any changes made from a clean workspace and saves a passing result as an unfinished draft, even in Instant Live. Review it before publishing. Failed checks block saving. Background reviews and other CLI adapters have separate limits.

### Small changes with agy

Select a heading with **Pick Element** and ask “Change this heading to Volunteer desk.” You can also name the file, for example “Change the footer colour in views/index.etlua to match this screenshot.” For an unambiguous small template or stylesheet in a clean workspace, Studio can give Antigravity numbered source lines and your references in one request. The agent proposes a short replacement. Studio checks the change before saving it under your existing publishing setting.

**Show steps** separates setup, focused response and checking time. This path can save tool calls. Speed also depends on provider load, context and attachments. Past full runs can take much longer, so the focused phase omits the historical duration.

If the agent asks for more context, Studio starts the regular workspace run and counts the extra call against your daily limit. Ambiguous targets and larger tasks start in the regular workspace. You can ask for a “full workspace” edit explicitly. Invalid replies and conflicting edits stop the focused request without applying the proposal. Check the current draft before retrying.

### Optional terminal

Chat works on the draft using the configured agent. To review a separate copy first, open **Terminal** as an administrator. Expanding it for the first time lets you choose an environment. On a phone tap **Chat** to return to your messages. Collapsing the terminal keeps the session open. For a separate copy, choose [**Isolate**](isolated-agents.md), sign in there and review the diff before selecting **Apply to draft**. If you prefer to experiment without an account, open [Offline Linux](offline.md) and inspect the app files in `/work`. Offline changes disappear on exit.

Choose **Connected shell** only for trusted work. It lets administrators edit files directly and use the site's AI accounts. Keep secrets out of commands and pasted output. If you block browser storage, keep the tab open while working and check the active session after reloading.

## 3. Check the draft

Choose **Test draft** or open **Tests** on a phone. Review the phone and desktop widths and inspect the notes even when checks pass. In the recorded sample, Studio ran 18 page checks and 27 interactions. The 12 notes included small touch targets. Try tapping the controls yourself.

## 4. Publish deliberately

In Safe Preview choose **Publish** when ready. Open `/` in a private browser window and check what a visitor can do. **History** lets you inspect snapshots or hold a version live while you work. Restoring code leaves current business data in place. Keep a [separate backup](operations.md#back-up-and-restore).
