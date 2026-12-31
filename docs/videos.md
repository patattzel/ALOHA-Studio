# Video guides

Choose a walkthrough or open **Steps and timestamps** to jump to a particular action. The examples use fictional data. For the local preview workflow, use the latest Studio build from the main branch. Riverfest has background music. The other three guides are silent.

## Install Studio

<Film id="install" title="Docker Compose or native Ubuntu" chapters />

Choose [Docker Compose](docker.md) or [Ubuntu Server 24.04](vps.md). Each guide includes the commands shown in the film and explains how to read your generated password. On a remote host, [open an SSH tunnel](operations.md#private-access) before signing in.

Using Cloudron? Follow the [two-domain installation guide](install.md#cloudron) instead.

## Build a volunteer planner

<Film id="tour" title="Your first project" chapters />

[Create a private planner](getting-started.md) without connecting an AI account. Check the shift list on a phone, run **Test draft** and open **History** to see the version visitors can use.

## Build Riverfest from scratch

<Film id="riverfest" title="A festival dashboard in five prompts" chapters />

Start with a private blank project. Ask for the smallest useful dashboard in Chat, then look at the result before making the next request. When something breaks, tell the agent which action failed, on which page and at what screen width.

The video replays the prompts, replies and file changes from five earlier Antigravity runs. We recorded the final steps in Chrome with the draft open in Studio.

**Try the save at 0:46.** Under **Gate Stewards**, choose **Assign to Team Nova**. The open count drops from four to three. Select **Reload preview** beside the address field. The count should still be three and the request should say **Assigned to Team Nova**. This saves the assignment in the draft database. The live site stays unchanged.

::: details Read the five prompts and see what changed

### 1. Ask for a first draft

> Build a simple English dashboard for Riverfest in Basel. Show attendance, capacity and open crew requests. Use sample data. Start with a list, no map yet. Keep it in this ALOHA project and let Studio run the checks.

The first draft showed five zones and four requests. It inherited the project name. The list gave the crew no sense of where the venues were.

### 2. Replace the list with a map

> The title should say Riverfest. The list is hard to navigate. Add a large illustrated map of the Rhine with trees, bridges and clickable pins for all five zones. Keep crew requests beside it. Use dark pine, mint and orange.

The illustrated map worked on desktop. In the original run, Studio caught a two-pixel overflow at 320 px and kept the previous version live.

### 3. Fix the narrow layout

> Studio caught a 2px overflow at 320px. Make the crew filters wrap, stack tight rows and give the pins 44px tap targets. Keep the whole map visible. Fix the layout without hiding overflow.

The revised layout passed all six width checks. The crew could inspect a location, but still had to leave the page to dispatch a team.

### 4. Assign a crew

> I can see the requests but I cannot act on them. Let me assign Gate Stewards to Team Nova in one tap. Update the open count and keep the assignment after reload with SQLite. Use a CSRF-protected form. Make the filter buttons at least 44px tall too.

The new draft returned HTTP 500. The error log pointed to the database call in the homepage route.

### 5. Repair the database query

> The preview now returns HTTP 500. Fix the database query and keep all four requests. Studio points to app.lua line 186. Lapis already adds SELECT for db.select. Use the full-query API. Only Team Nova should be accepted for the assignment.

After the fix, one click assigned Gate Stewards to Team Nova. The open count dropped from four to three. Reloading the page preserved the assignment in SQLite.

:::

The error message and line number belong to this example. Use the details from your own report. To practise with an existing website, [import the separate Riverfest example ZIP](migrate.md#try-the-english-demo).

## Give an agent a copy

<Film id="isolate" title="Offline shell and isolated agents" chapters />

The [offline shell](offline.md) has no network access. [Isolate](isolated-agents.md) gives a CLI a separate project copy and a limited list of network destinations. Sign in inside the guest only after checking that list.

The film shows example Antigravity commands. We made the sample CSS edit directly in the guest shell to demonstrate **Review changes** without using a provider account. Check the entire proposal before applying it to your draft.
