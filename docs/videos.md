# Video guides

These walkthroughs use local Ubuntu installations and fictional data. They show an earlier layout. From 0.16.0, Studio opens in **Chat**. Use **Browse templates** to start with an example, **Import site** for a URL or ZIP, or expand **Terminal** to follow a CLI walkthrough. The first video includes music. The remaining guides are silent.

## Build Riverfest from scratch

<Film id="riverfest" title="Build a festival dashboard with agy in five prompts · 56 s" />

Choose **Start from scratch** and keep the project private. Enter your first prompt in **What should your app do?** to send it to the configured agent at launch. If you prefer to work in the terminal as shown here, leave that field empty and give the prompt to your agent there. Open the preview before you ask for the next change. If Studio flags a problem, give the agent the specific symptom and the screen size or route where you saw it.

The film follows one project across five agy runs. These are the complete prompts from that run. Adapt each follow-up to your own preview. The error on line 186 was specific to our draft.

::: details Read the five prompts and see what changed

### 1. Ask for a first draft

> Build a simple English dashboard for Riverfest in Basel. Show attendance, capacity and open crew requests. Use sample data. Start with a list, no map yet. Keep it in this ALOHA project and let Studio run the checks.

The first draft showed five zones and four requests. It inherited the project name, Atlas Festival. The list gave the crew no sense of where the venues were.

### 2. Replace the list with a map

> The title should say Riverfest. The list is hard to navigate. Add a large illustrated map of the Rhine with trees, bridges and clickable pins for all five zones. Keep crew requests beside it. Use dark pine, mint and orange.

The illustrated map worked on desktop. Studio caught a two-pixel overflow at 320 px and kept the previous version live.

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

We used a blank ALOHA project on a local Ubuntu installation. A temporary local bridge passed the prompts and project files from the Studio terminal to agy on the Mac and returned the edited files. The film animates real screenshots, enlarges excerpts from the prompts and shortens the waits. The workspace used fictional festival data.

For a separate exercise with an existing website, try the [migration guide](migrate.md).

## Install Studio

<Film id="install" title="Docker and native Ubuntu · 30 s" />

Clone the source, pick [Docker](docker.md) or [Ubuntu](vps.md), forward the port over SSH and sign in as the owner.

## Build a volunteer planner

<Film id="tour" title="Your first project · 24 s" />

[Create the starter](getting-started.md), inspect the phone layout, run the draft checks and open History.

## Give an agent a copy

<Film id="isolate" title="From an offline shell to an isolated CLI · 30 s" />

Compare the [offline shell](offline.md) with [Isolate](isolated-agents.md), review the allowed network destinations and sign in inside the guest. The Antigravity task is an example command. Review changes before applying them.
