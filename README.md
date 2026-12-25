# 8Legs.ai

Platform for building AI agents: prompt, model, skills, Python tools, a knowledge base, and
distribution over a website widget and WhatsApp — configured in the browser, with no build step.

The in-app **Documentation** tab is the user-facing guide, and is written in English whichever
language the interface is set to. This file covers running and maintaining the deployment.

**What the product calls things.** The interface calls an agent an **AI Chatbot** (plural
*AI Chatbots*), everywhere a person reads: the interface in both languages, the Documentation
tab, the assistants' system prompts and their tool descriptions. That is a label, not a rename
of the thing: the table is still `agents`, the routes are still `/api/agents`, the assistant's
tools are still `create_agent` and friends, and the CLI still pulls an agent folder — renaming
any of those would break the data, the widget and every installed CLI. This file uses the
code's word throughout, and so does the manual wherever it is naming code rather than the
product.

## Stack

- **Frontend** — one file, `agentforge.html`: React 18 + Babel + Monaco loaded from CDNs
- **Backend** — Vercel Serverless Functions under `api/` (Node) plus two Python functions
- **Database** — Neon Postgres; an agent is a single JSONB row in `agents`
- **Models** — each organization's admin chooses: its own Anthropic or OpenAI key, or tokens bought from the platform (any model on OpenRouter, through the platform's one key)
- **Tools** — user Python executed by `api/run_tool.py` in a child process with only the tool's own variables, with `pip install` on demand; meant to run as a separate Vercel project (`tool-runner/`) that holds no platform secrets
- **Crawler** — `api/_crawlSite.js`, plain fetch over a site's own HTML and its sitemap
- **Live scraper** — Playwright + Chromium (`api/scrape_browser.js`), renders JS, one page at a time

## Layout

```
agentforge.html            the whole app
api/
  _agentRunner.js          one agent turn: RAG, DLP, tool loop, per provider
  _auth.js                 JWT sign/verify, checkAuth, checkAdmin
  _db.js                   Neon client
  _gmail.js                per-agent Gmail: token refresh, send
  _providers.js            an organization's own key: Anthropic (SDK) and OpenAI, in the chat-completions shape
  _settings.js             the account's provider/key/model, and resolving it
  _whatsappClaim.js        a phone number belongs to one agent
  agents.js, agents/[id]/  CRUD, documents, RAG retrieval, crawl
  admin/                   users, chat history, per-user agents, organizations, billing
  auth/                    login, register (open: makes an organization and its admin)
  chat-sessions.js         the Interactions list, filtered
  gmail/                   OAuth start, callback, status, disconnect, send
  whatsapp/                webhook, connection test
  widget/                  public embed endpoints
  cron/crawl-all.js        re-crawls every agent's sites
  cron/knowledge.js        indexes documents, and finishes the ones left half done
migrations/                schema changes, applied in filename order
  run.mjs                  the migration runner
privacy.html               public privacy policy, served at /privacy
terms.html                 public terms, served at /terms
schema.sql                 initial schema
seed_demo.js               demo data
```

## Setup

```bash
git clone https://github.com/oribasson25/agents.git
cd agents
npm install
```

1. Create a Neon project and run `schema.sql` in its SQL editor.
2. Import the repo in Vercel and set the environment variables below.
3. Apply the migrations (see next section).

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | Neon connection string |
| `JWT_SECRET` | yes | signs login tokens and the Gmail OAuth state |
| `GOOGLE_CLIENT_ID` | for Gmail | OAuth client for the `send_email` tool |
| `GOOGLE_CLIENT_SECRET` | for Gmail | same |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | first run | used once, to create the first administrator on a database with no users. After that anyone signs up from the login screen |
| `CRON_SECRET` | yes | the crons (`/api/cron/*`, `/api/wa/*`) refuse every caller without it |
| `TOOL_RUNNER_URL` / `TOOL_RUNNER_SECRET` | recommended | where tool code runs: a separate Vercel project made from `tool-runner/` (see its README). Without them it runs in this project's `/api/run-tool`, next to the platform's secrets |
| `CONNECTIONS_KEY` | recommended | encrypts connection tokens and linked WhatsApp keys; derived from `JWT_SECRET` when unset, so set it before ever rotating `JWT_SECRET` |
| `APP_URL` | no | base URL for the OAuth redirect and for the platform's calls to itself; derived from the request when unset. Normalised on read (whitespace stripped, scheme added, trailing slash dropped) — a newline pasted in here used to reach Google inside `redirect_uri` and get the whole flow rejected |

Leaving `JWT_SECRET` unset makes every function instance invent its own random key, so nobody
stays signed in and the Python runner refuses every call — set it.

### Knowledge base

A document is stored as it was written. Beside it, `knowledge_chunks` holds its pieces and
`knowledge_vectors` their embeddings (migration `065`, which needs the `vector` extension Neon has):

- **Pieces** (`api/_chunks.js`) follow the document: headings, numbered clauses, tables (each piece of
  one keeps its header row) and question-and-answer pairs, about 700 characters each. A piece knows
  its document and its section.
- **Words** (`api/_lex.js`): BM25 in SQL over Hebrew-aware forms of each word.
- **Meaning**: `baai/bge-m3` through the platform's OpenRouter key, or `text-embedding-3-small` on an
  organization's own OpenAI key (`KNOWLEDGE_EMBED_MODEL` overrides the first). An organization on its
  own Anthropic key has none, as Anthropic has no embeddings; it is found by the other two.
- **The questions each piece answers**, written by the organization's model and used for search only.

Saving a document indexes its words at once; the rest follows after the answer, and
`cron/knowledge.js` finishes what was cut off and indexes documents from before `065`. The rankings
are fused, the message is searched with the talk before it, and `knowledgeBlock` says how to use what
was found, the same on every channel and in the test chat (`POST /api/agents/:id/retrieve`). A
passage that was found is handed over with the text around it, and the document the question is about
whole when it is short, up to 12,000 characters in all (7,000 on a call). The chatbot also gets a
short outline of what the documents cover, and `search_knowledge` to look again with up to three
queries at once. Up to 8,000 characters in all, documents are handed over whole.

A question's vector usually comes back within a second, but now and then a request for one hangs. So
one that has not answered in 0.4 s (0.25 s on a call) gets another beside it, on the provider that
answers soonest, and the first answer counts. An answer waits for it 2.5 s at most (0.7 s on a call),
or 6 s (1.8 s) when the words found next to nothing. If it is late even so, the chatbot is told that
the search did not finish, not that the documents say nothing. The logs count these:
`[knowledge] the search by meaning was late`.

Until `065` has
run, everything falls back to the index before it.

**Releasing it:** merge, then `npm run migrate`. The cron then indexes the existing documents, a few
each minute, by words and meaning. The questions each piece answers cost a model call, so for those
documents the Knowledge tab offers it with a button. `node migrations/backfill-knowledge.mjs --dry`
says how many are waiting, and without `--dry` does it now. No document's text is changed.
`npm run probe:knowledge` covers the pieces, the words, what is searched and what the chatbot is
told.

## Models

Every call to a model goes through the server — the gateway in `api/_llm.js` — in the
chat-completions shape. Where it goes is the organization's **model source**
(`org_billing.model_source`, migration `044`), which its admin chooses in **Settings › AI models**
(`/api/org/models`):

- `'anthropic'` / `'openai'` — **its own key** (`org_model_keys`, sealed like a connection's
  tokens; only the last four characters ever come back). `api/_providers.js` sends the call: to
  OpenAI as it is (less what only OpenRouter takes, `max_tokens` as `max_completion_tokens`), or to
  Anthropic through the official SDK, translated to the Messages API and back — system messages,
  tools and tool calls, tool results, pictures, JSON schemas (`output_config.format`), web search
  (Anthropic's own tool), prompt caching, and the server-side refusal fallback on the models that
  take it. Forced tool choice and sampling parameters are dropped, because current Claude models
  refuse them. Free on 8Legs: the platform's ceiling, its share for strangers and the markup do
  not apply; the organization admin's own limits do, counted at the provider's list price (priced
  from OpenRouter's catalog, `catalogIdOf`). The key is checked (its model list read) before it is
  stored. Web search on an OpenAI key is refused with a message.
- `'platform'` — **tokens bought from the platform**: the platform's one OpenRouter key, on any
  OpenRouter model, once the platform admin has turned them on (`org_billing.platform_enabled`).
  The admin of an organization asks for them from Settings, which records a `token_requests` row
  (Admin › Usage lists them) and opens a ready-made email to the platform admin.
- `null` — not chosen yet: every call is refused with `NOT_SET_UP`, and a banner across the top
  sends the organization's admin to Settings. **Every organization made by sign-up starts here**,
  with the platform's tokens off, so an open door never reaches the platform's OpenRouter money.

The platform admin sets the platform side up under **Admin › Platform** (the OpenRouter key,
default model and ceiling) and **Admin › Usage** (each organization's tokens on or off, its model on
them, monthly cap and markup): the OpenRouter key (sealed in `platform_billing`, checked with
OpenRouter before it is stored), a default model, a model per organization where it should differ
(`org_billing.default_model`), and a monthly ceiling in dollars. `getUserSettings` resolves every
person to their organization's source and default model; `configUsable` is true once that source
can reach a model. `orgRoute` (cached 30 seconds per instance, dropped on a change) is what the
gateway reads before each call.

The browser's calls (the test chat, the building assistants, Autopilot, the home chat) post to
`/api/llm`; the server ones (the channels, knowledge processing, the automation AI step, Jarvis,
the groups and learning a group) call `llmFetch` directly. Jarvis's web search is a tool of its own
that asks OpenRouter's `web` plugin on the same model (`webSearch`), or Anthropic's search tool on
a Claude key. The groups ask for their decision as a JSON schema when the model supports
structured outputs, and in words otherwise; prompt caching is marked only for `anthropic/` models.

Every successful call is a row in `llm_usage`: organization, the member who set it off (none for a
widget or WhatsApp visitor), what it is charged to (`item_type`/`item_id`), tokens, `via`
(`openrouter`, `anthropic` or `openai`) and the cost. On the platform's tokens, before each call
the month's spend (UTC calendar month) is compared with the ceiling, and once it is reached every
call is refused with a message until the 1st — the platform stops itself rather than wait for
OpenRouter's own budget to refuse. A 402 from OpenRouter (no credit) or a 403 (a workspace budget)
is OpenRouter refusing the platform's account: the caller gets `PROVIDER_REFUSED` with OpenRouter's
own words, and the error log keeps them (source `openrouter`). `npm run probe:llm` checks the
gateway and the settings resolution, `npm run probe:signup` sign-up and the own-key path.

A row that cannot be written (the call went through and cost money) goes to the error log with
source `billing`, the organization, the model and what it cost, rather than vanishing.

**Checking the figures against OpenRouter.** OpenRouter counts everything spent on the key, from
anywhere: a script or a test run with the same key is on its bill and in none of our rows. So
Admin › Usage sets the two side by side over the same stretch, and when OpenRouter counts more than
the platform recorded (by more than 5 cents and 5%) it says so in red. **Start counting again**
(migration `052`) sets the past aside to compare from a clean moment: every `llm_usage` row moves
to `llm_usage_archive` (whole, as JSON), every `llm_month_spend` counter goes back to $0 (the
ceiling, every organization's cap and every limit, though holds of calls in flight stay), and
OpenRouter's lifetime figure for the key is written down (`openrouter_usage_baseline`, with a hash
of the key), all in one statement. From then until the 1st the screen shows OpenRouter's count
since that moment; a new key in between has no figure to compare until counting starts again. It
refuses to reset when OpenRouter cannot say what the key has used. `npm run probe:usagereset`.

### Monthly caps and markup

There is no prepaid balance (migration `045` drops the old one, with its top-ups). The platform
admin sells tokens outside the platform and, once an organization has paid, turns its tokens on
and gives it a **monthly cap** in USD (`org_billing.monthly_cap_usd`; null means no cap of its own,
only the ceiling) and a markup percentage. Every call on the platform's tokens costs it
OpenRouter's cost × (1 + markup / 100), written as `charged_usd`; the cap is held and settled like
every other counter (`llm_month_spend` scope `org`), and the gateway refuses with `ORG_CAP` once it
is reached. An organization made by the platform admin in Admin › Organizations starts on the
platform's tokens, turned on, with the cap and markup typed there.

When an organization has reached its cap, or the platform its ceiling, or the organization has no
model source, strangers on the widget, WhatsApp and Jarvis get the platform's stop message
(`stopMessage`, Hebrew when they wrote in Hebrew; set in Admin › Platform, with a built-in
default), members see a banner, and the organization's admin sees this month's charges by item in
Team › Usage & limits (`/api/org/billing`) — only what they were charged, never the cost or the
markup; on an own key, the provider's list price. Admin › Usage shows the month's charges and
profit, which organizations are on what, the token requests, and warns about organizations on the
platform's tokens with no cap.

### Models per item, and monthly limits

An AI Chatbot (`data.model`), an automation's AI step (`config.model`) and an app (`app.json`
`"ai": { "model" }`) may name a model. On the platform's tokens any OpenRouter model goes (one
OpenRouter does not list runs on the default); on an own key, any model that key reaches — a
model saved under the other source is translated when there is an obvious match
(`providerIdOf`: `anthropic/claude-sonnet-4.5` → `claude-sonnet-4-5`), and anything else runs on
the default. The browser's test chat sends the draft's model to `/api/llm` the same way.
`/api/models` gives a member the source's models with their prices for the pickers: OpenRouter's
whole catalog × the markup, or the key's own models at the provider's list price.

`legs.ai(prompt | { system, prompt, messages, json, maxTokens })` lets an app call a model directly
(`op: 'ai'` in `api/app-run.js`), only when its `app.json` has `"ai"`; it is charged to the app.

The Apps list shows each app as a live thumbnail: `GET /api/apps` carries each app's `url`, and the
card frames it with `?thumb=1` (sandboxed to scripts alone, pointer events off). With that flag
`api/app-serve.js` sets `legs.thumbnail` and the handle refuses every op but `agent.info`,
`table.info` and `table.rows`, so opening the list spends nothing and writes nothing. This is a
courtesy in the handle, not a boundary on `/api/app-run`.

`usage_limits` holds the organization admin's monthly caps, in charged USD, on an item (`agent`,
`app`, `automation`, `number`) or a `member`. The gateway holds against both before each call and refuses with `ITEM_LIMIT` (strangers get the stop message)
or `MEMBER_LIMIT` (only that member is stopped). They are set in Team › Usage & limits
(`PUT /api/org/billing { kind, targetId, monthlyUsd }`).

`OPENROUTER_BASE_URL` overrides where the gateway sends calls, for local testing against a
stand-in; never set it in production.

## Language

Hebrew in a layout built for English needs help from the browser: a full stop
lands on the wrong side, and a truncated line loses its opening words because
the ellipsis goes to the head. `<html data-ui-lang>` carries the interface
language, and one stylesheet rule gives every block `unicode-bidi: plaintext`
while it is Hebrew, so each block takes its direction from its own first
letter. A saved chat title is the user's own words in either language, so those
rows carry `dir="auto"` whatever the interface is set to. `Eyebrow` drops its
mono, letter-spaced, upper-cased shape for a Hebrew label — that shape is an
English one, and Hebrew put through it comes out as spaced-apart letters.

The interface is English. `user_settings.assistant_language` (`en` or `he`) switches the whole
of it — chrome and assistants alike — and it is edited as **Interface language** in Settings.
In the browser it lands in one module variable behind `L(en, he)`, `uiLang()` and `uiDir()`;
`setAccountApi` keeps it in step with the account, so a save re-renders the tree in the other
language. The one thing that does not follow it is the **Documentation** tab, which is written
in English either way. One manual rather than two: two would mean one of them quietly falling a
release behind the other, and a stale manual is worse than one in a second language. Settings
says so under the switch.

**Asked once, on the account.** `user_settings.language_chosen` is what decides whether to ask,
and it is set only by an answer — the language screen posts `languageChosen: true`, and so does
touching the switch in Settings. Every other save round-trips whatever the server last said, so
saving an API key cannot silently answer a question nobody was shown. Migration 020 marks every
existing row as answered, because whatever those accounts are reading, they have been reading it
for a while.

It used to hang off the same `localStorage` flag as the tour, which got it wrong in both
directions: a second person signing in on the same machine was never asked, and the same person
on a new laptop was asked again. It also runs on a phone, where the tour does not — a spotlight
over a phone's nav is a different design, but this is a screen with two buttons on it.

## Sign-up

Anyone can sign up from the login screen: a username, a password (8 characters or more), a phone
number and, optionally, an organization name. `api/auth/register.js` makes a new organization with
the person as its admin, gives them the Chat app (no AI Chatbots), and signs them in on
Settings, where the first thing they meet is **AI models**. The organization has no model source
and the platform's tokens off until its admin connects a key or the platform admin turns its tokens
on, so nothing it does can spend the platform's money. The admin adds the rest of its people from
**Team**, each with a temporary password shown once.

A taken name is answered as such, which is a small enumeration oracle, so one address may probe
only so fast (`reg-ip:` bucket), and make only five organizations an hour (`signup-ip:`).
Invitation codes are gone: migration `045` drops `invite_codes`.

## Two tours

**The language, first of all.** Before either tour comes the one question — English or עברית,
written in both, because nobody can read the one they have not chosen yet. It is a screen of its
own rather than a step of the tour, and the tour waits for it: there is no point reading five
cards in a language nobody picked. A failed save still lets them carry on in the language they
chose. See **Language** above for where the answer lives.

**The platform, on arrival.** Five things pointed at in turn: a spotlight on one element, a card
beside it, **Next** to carry on. It changes screens as it goes — the home chat, AI Chatbots,
Tables, Interactions, Settings — so each step shows the real screen rather than naming it. Its
last card offers to build one of their own, which opens New AI Agent; the useful next thing is
building something, not reading more.

**The editor, once they have built one.** There is no sense teaching how a chatbot is put together
before somebody has one of their own, and accounts opened before 2026-12-14 were handed the
starter chatbots at registration — so "has a chatbot" is not the question. `seededFrom` was written
onto each of those copies, and accounts from before that marker fall back to the ids the account held
when the first tour ended; anything that appears after is theirs. The second tour then opens on
that chatbot and walks its base prompt, skills, tools, knowledge and test chat, naming it as it
goes.

That order also repaired a trigger that never fired: Autopilot opened itself only for an account
with no chatbots, which the starter agents made impossible, so no real user had ever seen it open.

Targets are `data-tour` attributes on real elements, never CSS selectors — a selector breaks
silently the next time something is restyled, an attribute breaks in `probes/tour-probe.mjs`. Each
step names the content it would rather point at and the menu item it settles for when that content
is missing, so a thin account still gets a whole tour; a step whose target never appears moves on
after 2.5s.

The spotlight is one element whose huge `box-shadow` spread paints everything outside the hole —
fewer moving parts than four panels, perfect rounded corners, no seams, and the same shadow
carries the amber glow. The card goes below the target, above it when that does not fit, and
*beside* it when the target is tall, so it never covers what it explains. The one thing this turns
on is the `zoom: 0.72` on `<body>`: `getBoundingClientRect` reports visual pixels and a fixed box
drawn inside the zoomed subtree is scaled again, so every measurement is divided by the zoom
first. Without it the ring lands 28% too small and up and to the left, which reads as a styling
wobble rather than a bug — hence the probe.

Not on phones; that shell has its own tree and a bottom nav. Both are marked seen there rather
than ambushing someone on a desktop later, and both can be replayed from the top of the
Documentation tab.

## Autopilot

**Switched off (2026-12-22).** New AI Agent no longer offers it: it opens a choice between
**Advanced** (the editor) and a **Recording analyzer**. The wizard's code is still in the page,
and what follows describes it as it was.

A wizard that builds a whole AI Chatbot for somebody who does not know how to build one. It
opens by itself the first time an account with no chatbots is used, and **New AI Chatbot** now
shows a fork first: **Autopilot**, or **Advanced** — the editor, exactly as it was.

The design rests on one rule: when the wizard closes, nothing may be left that needs the editor.
So the site crawl, the file uploads, the table, the Gmail connection and the channel
all happen inside it, against the same endpoints the editor calls.

Nobody is asked about a base prompt or a skill. They are asked about the business and about what
has to happen, and `autopilotBrief` turns every answer into one paragraph that `autopilotGenerate`
sends to the account's model, which returns the name, opening message, base prompt and skills as
JSON.

Two of the screens are conditional, which is why the flow is an ordered list rather than
`step + 1`: knowledge is dropped when the plan says it is not needed, and connections appear only
when a tool was proposed. There is no key screen — models come from the platform.

Each screen is shaped by the one before it. `AUTOPILOT_CATALOG` holds six verticals, each with
four jobs; the jobs ticked on screen 2 decide which knowledge sources screen 4 offers, whether
screen 5 shows a Gmail button at all, and which columns a proposed table gets. Every vertical has
at least one job that needs a table and one that needs email, so there is always something to
branch on — `probes/autopilot-probe.mjs` holds that, along with the brief carrying every answer.

**The review loop** is what makes "no going back to settings" true. Screen 8 is a real test chat
beside a free-text notes field; each *Fix and rebuild* folds the notes back into the brief,
regenerates, saves and resets the chat, and raises the round counter. What has already been fixed
stays listed next to it, because after three rounds nobody remembers what they asked for. Only the
green **It all looks right** moves on to publishing, and publishing can be skipped.

A note on the file upload, because it failed in a way that left no trace. The `change` handler
clears the input the moment it returns, so the same file can be chosen twice — and the input's
`FileList` is live, so clearing it empties the list the handler just passed on. `uploadFiles`
awaited before reading that list, by which point it was empty: no row appeared and no document
arrived, and nothing was logged either way. It copies the list synchronously now, before anything
can yield. `ensureAgent` was fixed alongside it — it read the agent id out of state, which has not
landed when a second caller arrives, so two quick actions could each create an agent; the id lives
in a ref and concurrent callers share one promise.

Two things worth knowing about the plumbing. The agent row is created on the way into screen 4,
because documents, a crawl and a Gmail token all need something to hang off. And the answers live
in `sessionStorage`, because connecting Gmail hands the browser to Google and gets it back a
minute later — the return lands back in the wizard rather than in the editor.

**Tools, only where there is no alternative.** Almost nothing needs code: knowledge answers
questions, the table records what is collected, Gmail sends, the crawler reads the site. A tool is
for the one thing none of those reach — another company's system. `autopilotDetectTools` runs once,
on the way out of the abilities screen and only when free text was written, and is instructed to
refuse by default: an empty list is the expected answer, and then screen 6 never appears. When one
is warranted, the screen names it in the owner's words, names the service, and gives each
credential a field, numbered steps for fetching it and a link to the right page. `autopilotWriteTool`
then writes the Python per tool, one call each; a tool that does not come back is dropped rather
than saved half-written, because a broken tool inside a chatbot its owner cannot read is worse than
no tool. At most two.

## The home screen

The first screen after login is a conversation, not a list: the mark animated in the middle of
the page and one input under it. `HomeChatView` and the Assistant chat are two dressings of
`usePlatformAssistant`, the hook that holds the conversation, the tool loop and the saving —
so the home screen builds agents with the same tools the assistant always had.

Asking for a new agent — in any words, whether it is the first or the tenth — starts an
interview: `homeSystemExtra` tells the model one question per message, and to call
`create_agent` as soon as it knows the job rather than at the end. A question about the
platform, or a change to an agent that already exists, does not: those are answered or done in
one turn. Which of the two a turn is, is the model's reading of what was asked, not a count of
how many agents the account has. When a question has a few likely answers the model ends its
message with a `::options:: a | b | c` line, which the screen turns into buttons; a model that
omits it just produces a message without them.

The screen opens on the time of day and the user's name — `greeting()` — with night counted as
evening, since "good night" is a goodbye.

Two things reach this screen from elsewhere: a conversation picked in the sidebar, and a
question a "build it for me" button asked. They are instructions, not state, so the screen
reports back through `onHandoffUsed` and App clears them. Without that, leaving Home and
returning replays the last one — the screen never opens fresh, and a seeded question is asked
again, and paid for again, on every visit.

Beside the thread, `AgentBuildCard` shows the agent this conversation created or changed —
role, skills, tools, channel — filling in as answers arrive. It appears only when there is
something to show, and on a phone it rides inside the thread instead of in a column.

The agent list lives under **Agents**; every route into the editor (a link from Interactions,
the assistant history, the Gmail OAuth return) navigates there. "Build with the assistant",
wherever it is clicked, opens the home chat with that question already asked instead of the
floating bubble — which is hidden on the home screen, since the screen is already a chat.

## Phones

A phone is anything matching `MOBILE_QUERY` — under 768px wide, or a touch
screen held sideways and under 500px tall — and the stylesheet's phone block
uses the same query.

**The keyboard.** On iOS an open keyboard shrinks the visual viewport and leaves
the layout viewport, `100dvh` and every `position: fixed` box where they were,
so anything sized or pinned to the screen ends up under the keys.
`useViewportHeight` writes `visualViewport.height` into `--app-h` and its
offset into `--vv-top`, and `.m-app` is pinned to exactly that rectangle. The
shell also carries `transform: translateZ(0)`, which makes it the box every
`position: fixed` inside it is laid out against — so a dialog, a sheet or a
drawer is centred in, and capped by, what can be seen. Things that would
otherwise render beside the shell (the delete confirmation, the first-run
wizard, the language screen) are passed in as its children for that reason,
and the sign-in and set-a-password screens sit in a `PhoneFrame` that does the
same. While a text field has focus the root carries `data-typing`: the tab bar
steps aside, a focused textarea is capped to the room above the keys so it
scrolls inside itself, and the field is scrolled to the middle of what is left
whenever the keyboard opens, resizes, or focus moves under it. Android gets
`interactive-widget=resizes-content`, which shrinks the layout viewport too.

**Dialogs** mark their backdrop `.m-scrim` and their panel `.m-dialog`; on a
phone that makes them a sheet from the bottom, full width, sitting on the
keyboard and scrolling inside itself. A new dialog needs both classes.

**Depth.** A screen opened inside a tab (an automation, an app, a table) calls
`useMobilePage({ title, onBack })`: the top bar shows its name, back returns
to its list rather than Home, the tab bar steps aside, and the screen drops the
header the desktop draws for it. Outside the phone shell the hook does nothing.

**Automations** are a list of steps on a phone (`AutoStepList`, the canvas's
boxes in the order a run reaches them, each with where it leads and a ＋ per
port), with the canvas one tap away; the canvas pinch-zooms. A step opens over
the whole screen. **Code** on a phone is a plain textarea (`PhoneCodeArea`):
Monaco on iOS loses the caret and lets autocorrect rewrite keywords. Tables
marked `.m-cards` become a card per row, each cell labelled from `data-label`.

The whole app is one unhashed HTML file, so `vercel.json` sends it with
`max-age=0, must-revalidate`. Without that a phone can go on serving an old
build for days after a deploy — which looks exactly like a feature that never
shipped.

The phone shell is a separate React branch (`MobileApp`), and two desktop leaves reach into it
where their proportions do not survive the trip. The test chat (`ChatTestDrawer fullScreen`)
re-cuts its header, padding and composer, because the phone drops the app's 80% zoom and an
iOS-forced 16px field beside a rectangular button comes out squashed. The agent editor's
sections are a row of tabs that scrolls sideways, so what is in them gets the whole width; a
skill or a tool opened inside a tab reports `onDetail`, and the tabs and the agent header step
aside so it gets the whole screen.

## Drafts

Editing in the browser never writes to the live agent: a `PUT /api/agents/:id`
with no branch lands on the agent's draft, opening one if it has none, and
answers with `_branch` set to what it wrote to. The browser reads that back and
notes it on its copy (`SET_BRANCH`), which is what makes the publish bar appear
the moment you type instead of on the next full load of the agent list. The
save is debounced, so that action carries only the branch — replacing the whole
record with the response would undo whatever was typed while it was in flight.

## Assistant conversations

The platform assistant is also a chat beside the page, opened by the ✨ Assistant button in the
bar across the top of every screen but Home (or from the ⌘K search, with a question). Every turn of every assistant — platform, tool and skill — is saved to
`assistant_sessions` (migration `012`) through `PUT /api/assistant-sessions`. A row in that list clamps its title to two lines, and the clamp is on a span
inside the button rather than on the button: a button cannot be a
`-webkit-box`, so the engine drops the clamp silently. The row also sets
`flex-shrink: 0`, or a short window squeezes a three-line title into two lines'
worth of box and slices the last one through the middle. What a conversation is
called is derived from
its messages by `sessionTitle`, wherever it is listed: the first thing the user typed
themselves — never the sentence a "build it for me" button put in their mouth — and only its
first sentence, since no list column shows a paragraph. Deriving it at display time rather than
trusting the stored `title` also repairs the rows saved before this existed. The sidebar lists
the recent platform conversations under the nav items and reopens one in the home screen;
**All conversations** below them opens the full history, with filters per kind, a keyword
search over the transcripts, and each conversation's tool calls with their arguments and
results. Saving is fire-and-forget: a failure there must never interrupt the conversation.

## Error log

Failures are recorded in `error_log` (migration `011`) so the assistants can read them back:
tool exceptions raised mid-conversation, turns the widget or WhatsApp could not produce, Graph
API rejections including an expired token, and provider errors. `api/_errorLog.js` writes them
— never throwing, since it runs inside somebody else's catch — prunes rows older than 14 days
on write, and `GET /api/errors` returns them scoped to the caller's own agents.

The browser keeps its own session log for test runs and provider errors. Together they are what
the tool assistant, the skill assistant and the platform assistant receive, so "fix it" works
without pasting a traceback.

## Width

A screen you work in takes the window: the agent editor, the grid of AI Chatbots, the
Interactions table and Admin drop the content column's cap and its deep bottom padding, which
is there so a scrolling page ends clear of the edge. On a 1512pt laptop that was 289px of
gutter and 80px at the bottom going spare. Documentation and Settings keep the 1460 measure —
a line of prose two thousand pixels long is a line nobody finishes.

## The mark as an avatar

An AI Chatbot does not wear an emoji or an uploaded picture: it wears the platform's own mark,
drawn in one of eight colours, with no tile or frame around it. What is stored in `avatar` is a
hex colour. Anything stored before this — an emoji, a data URL — resolves through
`avatarColor()` to one colour of the palette by hashing its own text, so an old AI Chatbot
keeps a stable colour without a migration and without losing its row.

The drawing (the headset spider, which is also the platform's own logo) lives in three places
that cannot share code: `mascotMarkPaths(color)` in the browser as JSX, `markSvgString(color)`
in the browser for the embed snippet it hands out as text, and `avatarSvg` in `api/_mark.js`
for the widget the server renders into somebody else's site. The palette is duplicated in the
last of those; `probes/render-probe.mjs` checks the two lists still match.

## Tables

Rows an account keeps and its agents read and write — a price list, orders, leads. A table
belongs to the account, not to one agent, so several can answer from the same rows; which
agent may touch which is a list of table ids on the agent itself (`data->'tables'`), so it
travels with the agent through export, branches and the CLI.

Rows are JSONB against a column definition (`data_tables.columns`), not real Postgres columns:
a table per user table would mean running DDL on somebody's input at runtime and a migration
every time they add a field. Values are coerced to their column's type on the way in, so a
number column never holds `"about fifty"`. Renaming a column keeps its key and the rows follow
it; dropping one leaves the value in the row, invisible but recoverable.

An agent gets four tools, and only when it has a table ticked: `table_list`, `table_find`,
`table_add_row`, `table_update_row`. There is no tool that deletes a row or reshapes a table —
those belong to the person whose account it is. Access is gated twice: the table must be the
owner's *and* ticked on the agent, so a ticked id belonging to somebody else opens nothing.

`api/_tables.js` holds the logic, and all three callers run it: `_agentRunner.js` for the
widget and WhatsApp, `api/agents/[id]/tables.js` for the browser's own tool loop in the test
chat, and the platform assistant, which additionally gets `create_table`. The test chat goes
through the server rather than calling the table endpoints directly, or it would reach tables
the agent is not allowed to touch and stop telling you the truth about your agent.

Every row records who wrote it (`written_by`: `user`, or the agent's id), which is what the
sheet's footer reads back.

### What a field name means, and what a date is

Two things here were quietly losing people's data, both of them worse in Hebrew.

A field was matched to a column by its **exact** key or name, and anything else was dropped
without a word — while `table_add_row` still answered `Added a row`. A chatbot told somebody it
had registered them for an event and wrote `{}`; there are three such rows in the first table
anyone built. A field name now also matches with case, spaces, underscores and hyphens folded
(`שם מלא`, `שם_מלא`, `Full Name`, `full-name` are one column), and a tool that could not place
what it was given says so and lists the columns that exist instead of reporting a save.

Dates went through `new Date(value)`, which reads `9.1.2025` as the ninth month and then loses a
day converting a local midnight to UTC: the 9th of January was stored as **2025-08-31**.
`21/01/2025` was rejected outright and left in a date column as raw text. `parseDay` now reads
ISO as ISO and anything dot- or slash-separated day-first, which is how it is written here, and
assembles the day from its parts so no timezone can move it. A value that is not a day is
refused and named, rather than stored in a date column as prose.

## Gmail, and why only one address connects

`send_email` sends from the mailbox connected on that AI Chatbot (Tools tab), over
`https://www.googleapis.com/auth/gmail.send`. That is a **sensitive** scope, and while the Google
Cloud project's OAuth consent screen is in **Testing**, Google lets only the accounts listed under
**Test users** authorise it. Every other address is refused at Google's own screen and comes back
as `access_denied`, which reads as "no permission" and sends people looking for a setting here.
There isn't one — it is set in the Cloud Console, under APIs & Services -> OAuth consent screen.

Two ways out: add each address as a Test user (up to 100, quick), or publish the consent screen
and put the app through verification (slower, but the only thing that lifts the limit).

The same Testing status has a second effect worth knowing: Google **expires refresh tokens after
7 days** for an unverified app, so even a mailbox that works stops sending about once a week with
`invalid_grant`. `api/_gmail.js` reports that as TOKEN_EXPIRED and says to reconnect; publishing
the consent screen is what stops it recurring.

### Publishing it, step by step

`gmail.send` is **sensitive**, not **restricted**. That is the distinction that decides the cost:
sensitive means a review of a few business days, restricted would mean a CASA third-party
security assessment and a bill. There is no assessment here.

**The domain is `8legs.world`.** `8legs.ai` is the product name and does not resolve — nothing in
the submission may point at it, and no contact address may live on it. The values below are the
ones to paste; getting one of them wrong is the usual cause of a rejection.

| Console field | Value |
| --- | --- |
| App name | `8Legs.ai` |
| User support email | `oribasson25@gmail.com` |
| Application home page | `https://www.8legs.world/` |
| Privacy policy link | `https://www.8legs.world/privacy` |
| Terms of service link | `https://www.8legs.world/terms` |
| Authorised domain | `8legs.world` |
| Developer contact | `oribasson25@gmail.com` |
| Authorised redirect URI | `https://www.8legs.world/api/gmail/callback` |
| Scopes | `.../auth/gmail.send` and `.../auth/userinfo.email` |

The three public pages are already there and linked from the sign-in screen: `/` describes the
product, and `privacy.html` and `terms.html` are plain static files routed in `vercel.json` ahead
of the `/` catch-all. Both name the domain explicitly, because a reviewer seeing an app called
8Legs.ai on 8legs.world will otherwise ask.

Then, in order:

1. **Verify `8legs.world` in Google Search Console**, signed in as `oribasson25@gmail.com` — the
   same account that owns the Cloud project. This is the step most submissions fail on, and the
   failure is not reported as "unverified domain"; it comes back as a missing or unreachable home
   page. Either method works:
   - *HTML file* — Search Console gives a `google<hash>.html`. Drop it in the repo root, commit,
     push. Vercel serves root files as they are (`/widget-test.html` proves it), so it is live on
     the next deploy and Verify passes.
   - *DNS TXT* — a TXT record on `8legs.world`. Verifies the apex and `www` together, and does not
     need a deploy.
2. **Set `APP_URL` in Vercel** to `https://www.8legs.world` before submitting. Without it the
   redirect URI is derived from the request host, so a preview deployment sends Google a
   `redirect_uri` that is not on the authorised list and the flow dies at Google's screen.
3. **APIs & Services -> OAuth consent screen** — fill in the table above. Set the user type to
   **External**.
4. **Scopes** — add `.../auth/gmail.send` and `.../auth/userinfo.email`, and justify the first in
   one plain sentence: *the user connects their own mailbox so the chatbot they built can send
   email on their behalf; the app never reads mail, and holds no scope that would let it.*
5. **Demo video** — an unlisted YouTube screen recording showing the whole flow end to end:
   signing in at `www.8legs.world`, a chatbot's Tools tab, pressing Connect, Google's own consent
   screen with the scopes visible, and an email arriving. Google does not approve a Gmail scope
   without watching it be used, and a video that starts after the consent screen is the second
   most common rejection.
6. **Publish app**, then **Submit for verification.** Expect 3-5 business days and one round of
   questions. Answer from `oribasson25@gmail.com`, not from anywhere else.

Until it is published, each address that needs to connect goes on the Test users list — and keeps
losing its refresh token every seven days.

## Every chatbot knows the date

A model has no clock; left alone it answers "today" from wherever its training stopped, which is
how a booking chatbot offers an appointment in a year that has already gone. So the date is not a
tool a model may or may not call — `api/_now.js` builds a `## Right now` block that opens the
system prompt of **every turn of every chatbot**, and of the platform assistant, which writes
dates into tables itself.

It carries the weekday (a working day here is not a working day everywhere), the date in words,
the time, and `Today is YYYY-MM-DD. Tomorrow is …` — tomorrow because date arithmetic is something
models get wrong unaided — plus an instruction never to answer about the date from training.

The zone is fixed at `Asia/Jerusalem`, not read from the machine. A Vercel function runs in UTC
and a browser runs wherever its owner is sitting; if those disagreed, the test chat would be
telling you about a chatbot you do not have. The browser keeps a word-for-word copy of the block
for its own tool loop, and `probes/now-probe.mjs` compares the two across four instants, including
both sides of the daylight-saving change and an hour that is already tomorrow in Israel while
still yesterday in UTC.

## Saying which chatbot you mean

The home screen lists the account's chatbots under the suggestions. Picking one makes it the
subject of the conversation: an `About <name>` bar appears over the composer, the placeholder
changes to "What should change in …", and what is typed goes out as `About the AI Chatbot "<name>":
…`. The name rides in the message rather than only in the system prompt, so reopening the
conversation weeks later still says what it was about. The subject holds for the whole
conversation — the second question would otherwise lose it in silence — and is cleared by the ✕
or by starting a new chat.

Every chatbot card also carries **Edit with AI** beside **Edit**. It opens the home chat with a request
that names that chatbot and tells the assistant to read it before asking anything, so a change can
be described rather than found: "ask for an email too", "never promise a price". The assistant
makes it through the tools it already has. Naming the chatbot is also what gives the conversation
a title of its own instead of a column of identical ones in the history.

## Crawling a site

One URL on an AI Chatbot's **Knowledge** tab means the domain behind it, not the page. The crawl
starts at whatever that URL redirects to, follows every internal link from every page it reads,
and reads the site's `sitemap.xml` alongside — which is the only way to reach a page that nothing
links to. Four pages are fetched at a time, `robots.txt` is obeyed, and a page limit beside the
field (25 to 500) is what finally stops it.

Three things used to end a crawl on its first page, and each has a test in `probes/crawl-probe.mjs`:

- **A redirect to `www`.** The old loop kept the origin of the URL the user typed and compared
  every link against it, so a site that redirects `example.com` to `www.example.com` — most of
  them — threw away nearly every link it found. On one real site that was 3 links kept out of 44.
  `example.com` and `www.example.com` are now the same site. A subdomain is not, and needs its
  own URL.
- **A thin landing page.** Links were read after the "is there enough text here to store?" test,
  so a splash page or a JavaScript shell was skipped before anything was taken off it.
  Links are read first now, always.
- **`?` in the href.** The link pattern was `href=["']([^"'#?]+)["']`, which discarded every link
  carrying a query string. `?page=2` and `?id=7` are how a great many sites expose the rest of
  themselves. Query strings are kept, minus tracking parameters, and capped at eight variants per
  path so a filter page does not become infinite.

Some smaller things it now gets right: a page is decoded in the character set it declares, so a
Hebrew site served as `windows-1255` is stored as Hebrew rather than mojibake; a non-2xx response
is reported instead of filed as knowledge; two URLs that redirect to the same page are stored
once; and the previous crawl's documents are deleted only once this crawl has a page to put in
their place, so a site that is down for the afternoon does not empty the knowledge base.

It reads the HTML a server returns and does not run JavaScript. A site rendered in the browser
comes back near-empty, and the screen says how many such pages there were.

## Starter agents (removed)

Until 2026-12-14 every new account was seeded with a copy of each row in `starter_agents`
(migration `018`), a list an admin picked by hand in the Admin tab — which is how every sign-up
got `flycard` and `weather`. Sign-up and organization creation no longer do this: a new account
starts with no AI Chatbots, only the Chat app. The seeding code, the Admin panel and its
`/api/admin/starter-agent` endpoint are gone. The `starter_agents` table is left in place, unread,
and copies already handed out stay in their accounts; their `seededFrom` marker still keeps the
editor tour from counting them as the owner's own work.

## Migrations

`schema.sql` is the starting point; everything after it lives in `migrations/` and is applied
in filename order, once each, recorded in `schema_migrations`.

```bash
npm run migrate -- --dry   # list what would run
npm run migrate            # apply it
```

`npm run migrate -- --upto 032` stops after the files numbered up to 032 and leaves the rest
pending — for a release whose later migration must wait until its code is live (033 deletes the
model keys the code before 032 still reads; 045 drops the balances and invitation codes the code
before 044 still reads, so that release runs `--upto 044`, then the rest once it is live).
`--skip 045` leaves files starting with `045` pending while the ones after them run, so a release
need not wait on a migration held back for a decision (repeatable).

`046` must be applied **before** the code that ships with it: the conversations list, a run, the
tagging cron and the Tags, Issues and Dashboards screens all read its tables and columns.

`DATABASE_URL` is read from the environment or from a local `.env`. Each file is written to be
idempotent, so a first run against a database whose early migrations were applied by hand
re-applies them harmlessly, and a run that stops on an error can be repeated once the cause is
fixed. The runner splits files into single statements while respecting dollar-quoted blocks,
strings and comments.

`036`–`039` must be applied **before** the code that ships with them goes live: the session
check reads `users.token_version` (036), the model gateway holds cost on `llm_month_spend` (037,
with a fallback to the old checks until it exists), the WhatsApp router counts replies in
`wa_dm_replies` (038), and automation runs are claimed with `claim_id` (039).

Two migrations are load-bearing for features rather than performance:

- `007-whatsapp-hardening.sql` — adds `processed_at`; without it every inbound WhatsApp message
  fails, and adds the unique index that keeps a phone number bound to one agent
- `008-gmail-per-agent.sql` — moves Gmail tokens from user scope to agent scope; without it
  connecting a mailbox fails. It sets the old table aside as `gmail_tokens_user_legacy` rather
  than dropping it, and every agent reconnects

## Local development

```bash
cp .env.example .env       # fill in DATABASE_URL (and JWT_SECRET)
vercel dev                 # or serve agentforge.html and point it at a deployed API
```

There is no build step: editing `agentforge.html` and reloading is the whole loop. Because the
page is transformed by Babel in the browser, a JSX syntax error shows up as a blank screen —
worth transforming the `text/babel` script once before deploying if you changed it heavily.

## Automations

An automation is one trigger and a graph of steps, drawn on a canvas
(**Automations** in the sidebar) and run by the platform.

- **Triggers**: a manual run, a webhook (`/api/hook/<key>`), or a schedule
  (every N, a time of day on chosen days, or cron — in the platform's time zone);
  and the three under "Reaching out" below.
- **Steps**: Code (Python, the same runner tools use), HTTP request (method,
  params, headers, auth, body; imports a cURL line), If, Switch, Loop, Wait,
  Set values, Run automation, Output; and the ones under "Reaching out".
- **References**: a field reads an earlier step as `{{step_id.field}}`, the
  trigger as `{{trigger.…}}`, a secret as `{{secrets.NAME}}`, and inside a loop
  `{{item}}` and `{{index}}`. A field that is nothing but one reference keeps
  the value's type.
- **Draft and published**: the canvas edits a draft and saves as you go. Test
  runs the draft, for real. Triggers fire what was last published, and only
  while the automation is switched on. Every publish is kept as a version.
- **Runs**: every firing is kept for 30 days with what each step was given and
  returned. A Wait longer than a few seconds parks the run; the cron at
  `/api/cron/automations` carries it on, fires schedules, and picks up a run
  whose function died.
- **Secrets** are stored beside the automation, never in its definition, a
  version or a run log (their values are masked wherever they would appear).

### Reaching out: connections

Three more triggers — a WhatsApp message on a linked number, a new email, a
new table row — and the steps that go with them: Send WhatsApp, Ask for
approval (a yes/no on WhatsApp that parks the run until it is answered), Send
email, Find emails, Table, Ask AI Chatbot and AI.

Mailboxes and WhatsApp numbers are **connections** (`api/_connections.js`,
migration 031): linked once per organization by its admin, named, and used by
name. Tokens are encrypted at rest (AES-256-GCM; key from `CONNECTIONS_KEY`,
else derived from `JWT_SECRET`).

- **Gmail** reuses the Google client and the `/api/gmail/callback` redirect the
  per-chatbot flow already has on file; the connection flow is told apart by
  its signed state. It asks for `gmail.send` and `gmail.readonly`.
- **Microsoft 365** needs `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`
  from a multi-tenant app registered in Microsoft Entra, with the redirect
  `<APP_URL>/api/connections/callback` and delegated `Mail.Send`, `Mail.Read`,
  `User.Read`, `offline_access`. The steps are in the app under
  Documentation › Connections.
- **WhatsApp**: only a number's worker holds its connection, so a step queues
  the message in `wa_outbox` and the worker sends it a couple of seconds
  later — one at a time, at most 120 an hour per number.

### As files

`8legs pull --automation <name>` gives `automation.json`, `steps/<id>.py` for
each Code step, and `layout.json` (`api/_automationFiles.js`). `8legs push`
replaces the draft, all or nothing; `8legs run` runs it and prints every step;
`8legs publish` makes it live. An automation's GitHub repository holds what is
published: a push to `main` that validates is published.

### From elsewhere

A chatbot runs the automations ticked on it (`automation_list`,
`automation_run` — `api/_automationTools.js`). An app runs the ones linked in
`app.json`: `legs.automation('name').run(input)`. The platform assistant
writes, tests and publishes them.

The rules live in `api/_automationSpec.js` (shape, validation, references),
`api/_automationEngine.js` (the walk) and `api/_automationSteps.js` (what each
step does); `api/_automations.js` is the database side. `npm run
probe:automations` checks the first three without a database.

The HTTP step refuses addresses inside the platform's own network, resolving
the name and checking each redirect.

## Cron jobs

Python scripts the platform runs on a schedule, or by hand, that reach everything in it. The
organization's admins only: a script can do what its author can. On the **Cron jobs** screen, and
through the MCP server (`save_cron_job`, `run_cron_job`, `get_cron_job_run`…; guide topic
`cron_jobs`), so an AI can write one, run it, read what it printed and put it on its schedule.

```
api/_cronJobs.js      the jobs and their runs: who may, saving, claiming, running, the run's key
api/_cronSdk.js       the Python `legs` object a script finds, and the lines that run the script
api/cron-jobs.js      the screen's (and the MCP tools') endpoint
api/cron-call.js      what a running script calls: MCP tools, endpoints, email, WhatsApp, models
api/cron/jobs.js      the clock, every minute
```

- **A script is code in the tool runner**, with `timeout_seconds` (240) and `logs`. It gets no
  credential of the platform's: only its run's key (`8legs_run_…`, stored hashed), which works
  while that run is on and is dead the moment it ends or is stopped. Every call it makes goes
  through the same endpoints as the browser, as that person.
- **It acts as whoever last wrote its code** (`run_as`). Someone who only moves the schedule lends
  it nothing. **It outlives its author**: when they leave or stop being the admin, its runs go on
  through the organization's longest-standing admin (`cron_runs.for_org`), and an organization never
  loses its last admin. Such a run brings only what that admin is in the organization: not their
  personal agents, assistant conversations or settings, nor the platform admin's reach (`forOrg` in
  the token `_mcpDispatch.js` mints). An admin who holds a temporary password cannot act; when that
  is the only one, turns fail with that reason and the schedule stays on.
- **Once per turn.** A tick claims a job by moving `next_run_at` on; one running run per job is a
  unique index. A turn that comes while the last run is on is passed over. A run whose function
  died is closed after 6 minutes. A failed run is not retried.
- **What is kept**: the last 64 KB it printed and what it returned, with secret global variables
  and its own key masked; 300 runs a job, for 30 days.
- A script cannot start a cron job or answer a personal agent's card.

Migrations `066` and `070` must be applied **before** the code. `npm run probe:cronjobs` runs real
scripts on the real runner (it needs `python3`).

## Personal Service Agents Group

One person's private team of AI agents (**Personal agents** in the sidebar; `api/_psa.js`,
migration `040`). A chief they talk to, and assistants under it, each with a job, instructions,
a thread and a memory; any of them can search and read the web, keep facts, put work on a
schedule, and hand work to the agents below it. Nothing is shared: every row hangs off one
`user_id`, every query is scoped by it, and nothing reaches `chat_sessions`, Interactions or an
admin's view (the same rule as Jarvis).

- **Tables** — `psa_agents` (a tree by `parent_id`; the chief has none), `psa_messages` (one
  thread per agent: `user`, `assistant`, and an `activity` row for each step a turn takes),
  `psa_memory` (no `agent_id` is the whole group's; a title makes it a note), `psa_tasks`
  (schedules in the shape `_schedule.js` reads, plus `once`).
- **A turn** (`runTurn`) records what came in, builds the prompt (who it is, its manager and the
  agents below it, the group's notes and facts and its own, the schedules it can see, its
  instructions last, the date), and loops over the model with the tools its abilities allow:
  `web_search` (OpenRouter's `web` plugin, as Jarvis), `read_page` (`safeFetch` through
  `_netGuard.js`), `remember`/`forget`/`read_note`, `schedule_task`/`cancel_task`,
  `hire_assistant`/`update_assistant`, and `delegate` — which runs the other agent's turn there and
  then and hands back its answer. Reading and delegating calls of one step run in parallel, so
  several delegations work side by side; calls that write (hiring, scheduling, remembering) run
  one at a time.
- **Web content is data.** Search results, pages and delegated answers go back to the model marked
  as information. `read_page` opens only an address that appeared in the person's or a manager's
  message, a schedule's instructions, search results, or as a link on a page already read —
  exactly, or without its query — so a page cannot have the agent carry data out in a URL.
  Instructions an agent wrote (`instructions_by`, migration `041`) are given as a job description,
  never with the person's last say; facts are shown by who wrote them, and an agent can forget
  another's fact only when the person asks it directly. A hire never gets an ability its manager
  lacks.
- **Limits** (`LIMITS`) — 25 agents (checked by the insert itself) and three levels per group, one
  chief (a unique index), 40 schedules, a repeat no more often than every 10 minutes (every gap of
  a cron line, not only the first), 10 model calls and 6 delegations per turn, 8 tool calls per
  step, 40 model calls for one message and everything under it, one turn at a time per agent and
  six busy agents per person. A turn has 270 s (the chat function's `maxDuration` is 300); a
  delegation needs 45 s left to start, and with under 30 s left the agent is made to answer.
- **The screen** reads the thread every 1.5 s while a turn runs (`GET /api/psa/:id?after=&watch=`
  returns new rows and the activity rows still `working`), so each step shows as it happens.
- **No emoji.** An agent wears the first letter of its name in a colour of the platform's palette
  (`avatarColor` of its id), steps and abilities use line icons (`PsaGlyph`), and every agent is
  told never to write one. The `avatar` column is no longer written or read; an emoji stored
  there before is simply not shown. `render-probe.mjs` fails if any group screen renders one.
- **Messages and the platform** (`api/_psaReach.js`, migration `043`). Two more abilities, on by
  default. `send_email` / `send_whatsapp` send as the person from a connection they may use (their
  own first, then shared ones; never a colleague's private one): `sendMail` from `_mail.js`, and
  `enqueue` into the WhatsApp outbox for a linked number. `platform_help` / `platform` run the MCP
  server's tools (`_mcpTools.js`) through `platformApi` as the person, so an agent has exactly their
  access; only the tool names are in the prompt, and an agent reads a tool's arguments before it
  first uses it. The request a turn came in on travels with it (`tree.req`), so the endpoints see
  the same host, and changes the agents make mark the sidebar with `via: 'psa'`.
- **Waiting for the person's OK.** A message goes out at once only to the person ("me": the first
  mailbox they connected themselves, and `users.phone`) and to their trusted list (`knownContacts`):
  addresses and numbers in their own notes and facts (`source = 'user'`), in schedules they made
  (`created_by = 'user'`), and on cards they approved with "always allow" (`trust`, exact values on
  that channel). Text in a chat never counts — a pasted email can carry an attacker's address — and
  neither does a shared team inbox. Addresses must be plain printable ASCII (no invisible or
  lookalike letters). Anyone else, and every platform tool that is destructive, reaches outside
  (MCP's `openWorldHint`: test runs, running a tool, crawling), is live at once (a new chatbot,
  knowledge, an app, its files, who may open it) or takes something live (publish, switch on, roll
  back, secrets) — and `write_table_rows` into a table a live automation watches — becomes a row in
  `psa_approvals` and a card in the agent's thread. The card shows everything that will run (the
  whole email, every argument; secret values hidden and dropped once set) and names its target by
  id, resolved when it is made, so a rename meanwhile cannot redirect it. `POST /api/psa/:id/approve
  { id, decision, trust }` claims the card once (`pending` → `running`), runs it as the person, and
  writes back `done`, `failed` or `declined`. A card lapses after 7 days and a cleared conversation
  declines its cards. An agent's prompt lists its recent cards; a waiting card counts on the agent's
  badge and as a dot on Personal agents. Per message: at most 10 messages sent or asked for, 6
  cards, 40 platform calls, 20 recipients on an email.
- **Schedules** fire from `/api/cron/psa` every minute: the earliest due task of each person is
  claimed (`claimed_until`, up to 12 a tick), moved on to its next run first, then run side by side; the answer lands in the agent's thread
  with `meta.task` and counts as unread. A `once` task switches itself off.
- **Billing** — every call is the person's, with `source: 'psa'` and their user id, so member
  limits apply; Team › Usage & limits lists it as "Personal Service Agents Group".

`npm run probe:psa` runs the tree, schedules, prompts, scoping and whole turns (a chief
delegating to a researcher who searches the web, hiring mid-turn, the cron), and who a message may
go to without a card, approving and declining cards, and which platform tools wait, against a model
played by `fetch`, stand-ins for the mailbox, the outbox and the platform, and a database in memory.

Migrations `040`, `041` and `043` must be applied before this code goes live: the screen and the cron
read their tables and columns.

## The dots in the sidebar

A section gets an orange dot only for something you have not seen: what you changed in it from
outside these screens, through the MCP server (Claude or another assistant acting as you) or the
CLI, until you open the section; and, on Personal agents, an answer you have not read. A new
feature gets no dot.

- **Noting a change** (`api/_changes.js`, migration `042`). Both ways in already pass through one
  place each: the MCP server calls the platform's endpoints through `platformApi`
  (`api/_mcpDispatch.js`), and the CLI's personal access tokens are taken only by
  `checkAuthOrToken` (`api/_auth.js`). There, a write that succeeded is classified by its path
  (`changeOf`: chatbots and their knowledge, apps, automations, tables, connections, settings,
  team; a search, a test run or a tool run is no change) and kept in `unseen_changes`, one row per
  changed thing. A hundred rows written to one table are one change. The browser's own writes go
  through neither, so what you do on screen never marks it. The CLI's answer is not held up: the
  note is written under `waitUntil`.
- **Showing it** — `GET /api/changes` gives each section's count, up to three names (read from the
  things themselves, so a rename shows) and whether it came through MCP or the CLI, plus the group's
  unread answers. The screen reads it on load, every 45 s while the tab is in front, and on coming
  back to it; the dot's tooltip says what changed. The phone has the same dots on its tabs, on the
  ☰ and in the More list.
- **Clearing it** — opening a section (or clicking its item again) sends `POST /api/changes
  { seen }`, which deletes its rows; the chatbot list, which the app keeps in memory, is read again
  then. The screen open when the page loads counts as seen too, since it read its data then.

`npm run probe:changes` covers the classification, the one-row-per-thing upsert, the CLI's
successful and refused writes, and the endpoint; `mcp-probe` checks an MCP write marks its section
and a read or a refused write does not.

## Tags, issues and dashboards

What conversations and automation runs turned out to be about, what somebody has to fix, and
the numbers built on both (migration `046`; **Monitor** in the sidebar: Interactions,
Dashboards, Issues, Tags).

```
api/_tags.js          tag definitions, a tag on one item, and the tagging cron
api/_issues.js        issues: numbers, fields, who may see one, the conversation around it
api/_dashboards.js    a dashboard's spec, checked; every widget's numbers, worked out here
api/tags.js, api/tags/[id].js, api/issues.js, api/issues/[id].js,
api/dashboards.js, api/dashboards/[id].js, api/cron/tagging.js
```

**Tags.** An organization's admin (or someone who may edit everything) defines a tag: a name, a
description, `kind` `ai` or `manual`, what it covers (conversations, runs or both; every chatbot
and automation, or a list), and whether putting it on opens an issue. The rows are
`conversation_tags` and `run_tags`, with a foreign key to the conversation or run, so a pruned
run or a deleted conversation takes its tags with it. A person's change is a row with
`source = 'user'` and `state` `on` or `off`, which the model never touches — that is how a tag
someone took off stays off. The model writes `on`, or `no` for a tag it judged does not apply, so
it is not paid for twice: a run's `no` is final, a conversation's is judged again only once it has
new messages.

**When the model reads** (`runTaggingTick`, every minute). A conversation has no end, so it is
read once `updated_at` is `QUIET_MINUTES` (30) old, and again after it changes:
`tagged_through` holds the `updated_at` that was read, so a message arriving while the model
reads moves `updated_at` past it and the conversation is read once more. Whether it changed is
decided in SQL and `tagged_through` is written back from `updated_at::text`: the driver hands
JavaScript milliseconds while Postgres keeps microseconds, and comparing the two copies once made
the same twelve conversations look unread every minute. A run is read once it finished, live
runs only. Each item is claimed in the statement that picks it (`tag_claimed_until`,
`for update skip locked`). `dueTags` decides which tags are due: enabled AI tags that cover it,
that have not decided it, and where it has news — new messages inside `window_from`, or the tag
was armed (`armed_at`) after it was last read and it is inside `armed_from`. One call judges up
to `TAGS_PER_CALL` (20) tags, with room in the answer for each, and writes a one-line `summary`;
it is recorded in `llm_usage` with `source = 'tagging'` and no item, so Usage & limits lists it on
its own line. A run's input, output and steps go to the model with its automation's secrets
blanked out.

A failed read hands the item back for 30 minutes; a stop (no model source, a cap) for six hours,
and the rest of that organization's items in the tick are handed back without a call. After
`MAX_ATTEMPTS` (3) failures in a row the item is set aside as read — until it has new messages, or
a tag is applied to the past — so one broken conversation or a stopped organization can neither
be paid for nor hold the queue forever.

A new tag judges activity from its creation. Changing its scope or kind, or switching it back on,
moves `window_from` and `armed_from` to now; "apply to past" (`backfillTag`) first answers what it
would read — the days asked for, less what the tag already decided — and an estimate from this
month's average tagging call, and only with `dryRun: false` sets `armed_from` to the start of
those days and re-arms the tag. An empty list of chatbots or automations is refused rather than
read as "every one".

**Issues.** `issue_counters` hands out a number per organization in one statement. An issue
points at a message (`session_id` + `message_index`), a run step (`run_id` + `step_id`), or a
chatbot or automation, and copies the words into `quote`. `agent_id` and `automation_id` are
plain ids on purpose: who may read an issue is who may view that chatbot or automation
(`readableIds` in `_access.js`), and one about a deleted chatbot falls to the organization's
admin rather than becoming everyone's. A tag opens at most one issue per conversation or run (a
partial unique index). A new issue marks Issues in the sidebar of everyone else who may read it.

**Dashboards.** A spec is `{ range, widgets }`; `cleanSpec` checks every field against closed
lists (`FIELDS`) and refuses anything else, so a widget never names SQL. `computeSpec` reads the
rows of each source once for the widest range asked for — at most `MAX_ROWS`, scoped to what the
viewer may see — and `computeWidget` counts, groups, splits and averages in memory, with days,
weeks (from Sunday) and months on Israel's calendar. Issues are the ones opened in the range and
every one still open, so "open issues" means open now. The Overview is a spec in code, not a row.
`POST /api/dashboards/preview` computes an unsaved widget for the editor.

**MCP.** Sixteen tools (`list_tags` … `delete_dashboard`), each calling the endpoints above as
the person; `apply_tag_to_past` answers with the count and estimate until it is called with
`confirm: true`. `list_conversations` and `get_automation_runs` filter by tag, and
`get_conversation` numbers each message (the `message_index` `create_issue` takes) and adds the
tags with the model's reasons, the summary and the issues. The `monitoring` guide documents
every widget field.

`npm run probe:monitor` covers what a tag may say, which tags are due (news, "no", apply to past),
the prompt and how the answer is read, whole ticks against a model played by fetch (an issue
opened, teammates marked, "no" kept, tags asked in turns, a failed call handed back, a stopped
organization not asked again, a run's secrets blanked), issue numbers and fields, every widget's
arithmetic and the calendar, the sidebar's dots, and the MCP tools.

### One chat look

Every chat in the platform — the test chat and its history, Manual tests, Interactions, Home,
the platform assistant, the tool and skill assistants, the Personal Service Agents Group, and
Admin's chat history — draws its messages with `ChatLine` (the `cb-` rules in the stylesheet):
the person at the keyboard on the far side in the inverse surface, the other side a card with a
hairline beside its mark, no tails, the time inside the bubble, steps as a quiet line between
them, and actions (copy, open an issue) on hover. `TranscriptThread` draws a stored conversation
with its issues. The widget preview in the chatbot editor is the one exception: it previews the
customer's site, in the widget's own colours.

## Scheduled work

`vercel.json` registers two daily crons that re-crawl the configured sites (oldest first, each
site once per run; refused without `CRON_SECRET`), the every-minute crons for automations,
WhatsApp, the Personal Service Agents Group's schedules (`/api/cron/psa`), tagging
(`/api/cron/tagging`) and the organizations' own cron jobs (`/api/cron/jobs`), and raises
`maxDuration` for the crawler, the browser scraper and the WhatsApp webhook.

## Security notes

- An agent belongs to a user; every endpoint verifies ownership before reading or writing.
  Admins can act on any agent.
- The platform's OpenRouter key is sealed (AES-256-GCM) in `platform_billing` and never leaves the
  server. WhatsApp tokens and tool secrets live in the agent's JSONB row, in plaintext, readable
  by the account's owner.
- The platform assistant acts as the signed-in user through the same authenticated endpoints,
  so it cannot reach another account's data. It asks for confirmation before deleting an agent.
- Tool code is customers' Python. `/api/run-tool` takes only the internal secret; the browser
  goes through `POST /api/tool-run`, where an editor runs their draft and a viewer runs only the
  saved tool. The code runs in a child process whose environment holds only the tool's own
  variables — but a child can still read its parent's environment through `/proc`, so the real
  boundary is running `tool-runner/` as its own Vercel project (`TOOL_RUNNER_URL`), with nothing
  but `TOOL_RUNNER_SECRET` in its environment.
- Everything that fetches an address a customer chose (HTTP steps, the crawler, the browser
  scraper) goes through `api/_netGuard.js`: every address the name resolves to must be public,
  the connection is pinned to the checked address, each redirect is checked again and loses
  credential headers when it leaves the origin, and the body has one deadline and one size cap.
- A session token carries the account's `token_version`; a password reset or change raises it,
  which signs out every other session and revokes personal access tokens. Admin rights are read
  from the database on every request, never from the token.
- The widget and the WhatsApp webhook are public by design. Strangers are rate-limited per IP and
  per conversation, may send only user/assistant text (the last 20 turns), and one organization's
  strangers may use only a share of the platform's monthly ceiling (`org_public_cap_pct`, 50% by
  default). Watch **Interactions** and Admin › Usage for volume.
- Viewers of a chatbot never receive its WhatsApp token, app secret or tool variable values;
  editors do.
- `/privacy` and `/terms` are public on purpose, for Google's review.
- Sign-up is open, and a new organization reaches no model until its admin connects its own key or
  the platform admin turns its tokens on. An organization's own model key is sealed like the
  platform's and only its last four characters ever leave the server; checking a key is rate
  limited, so the endpoint cannot be used to test stolen keys in bulk.
- DLP masks credit-card and Israeli-ID shaped numbers before they reach the model and before
  history is stored. It is a filter for those two patterns, not a guarantee.

## Full-text search and language

Documents are indexed with Postgres's `simple` tokenizer, so Hebrew, Arabic and CJK text work
and matching is case-insensitive — but there is no stemming: "car" and "cars" are different
terms. Split long documents by topic and write them in the language users will ask in.

## MCP: connecting an outside AI

8Legs is an MCP server at `https://www.8legs.world/mcp`, so Claude (web, desktop, phone, Claude
Code), ChatGPT, Cursor or any MCP client can work in an account as the person who connected it:
build and change AI Chatbots, Tables, Automations and Apps, test them, and read conversations,
errors and usage. **Settings → Connect an AI** gives the address and the steps per client; the
Documentation tab has a section for people.

```
api/mcp.js            the endpoint: JSON-RPC over Streamable HTTP, stateless
api/_mcpTools.js      the tools (48), each a thin translation onto an endpoint
api/_mcpDispatch.js   runs the platform's own endpoint handlers in-process, as the person
api/_mcpGuide.js      the instructions sent on connect, and the guides (also MCP resources)
api/_mcpAuth.js       who is calling; OAuth clients, codes, grants
api/oauth/[step].js   discovery documents, registration, the approval page, token, revoke
```

**Stateless.** A client POSTs JSON-RPC and gets JSON back; there is no session id and no event
stream (GET answers 405, which the protocol reads as "no stream"), so any function instance can
answer any request. Nothing is pushed to a client, so nothing is lost by that.

**The endpoints decide, not the tools.** Each tool finds things by name or id and calls the same
handler the browser calls — `api/_mcpDispatch.js` imports them and runs them with a session token
minted for the person, valid five minutes and never sent anywhere. So organization roles, grants,
read-only redaction, drafts, validation and the one-number-per-chatbot rule all hold exactly as
in the browser, and a rule added to an endpoint later binds the MCP server the day it ships. The
dispatcher's route table is the whole of what is reachable: no tokens, no password, no Admin.
Two tools go under the endpoints on purpose: `test_chatbot` runs a turn with `runAgentTurn`
(there is no endpoint for a server-side test turn; it is saved as a test conversation through
`/api/chat-sessions`), and `get_app` reads files through `loadApp` because the files endpoint
makes a GitHub repository on first read.

**What reaches the model.** A chatbot's tool secrets and WhatsApp credentials are never returned
(`update_chatbot` patches onto the stored record, so they are kept without being seen), and are
blanked out of what `run_chatbot_tool` and `test_chatbot` return, in case a tool prints its
environment. Each connection is limited to 240 calls a minute. What
visitors, table rows, crawled pages, tool output and error logs said comes back inside
`<untrusted_data>`, as the platform assistant already does. Tool annotations mark what reads,
what writes, what destroys and what reaches the outside world, so a client can ask first.

**Signing in.** Two credentials reach `/mcp`, both rows in `api_tokens` (migration `040`):

- `8legs_pat_…` — a personal access token **made for MCP** in Settings → Connect an AI (scope
  `mcp`), sent as a header. Claude Code, Cursor, VS Code. Full access. A token made for the CLI
  is refused at `/mcp`: one leaked from an old checkout must not wake up able to read every
  conversation.
- `8legs_mcp_…` — OAuth 2.1, for clients that sign in on their own (claude.ai, Claude Desktop,
  ChatGPT, Claude Code's Authenticate). The client finds the server through
  `/.well-known/oauth-protected-resource/mcp` (named in the 401's `WWW-Authenticate`) and
  `/.well-known/oauth-authorization-server`, registers itself (`/oauth/register`, RFC 7591), and
  sends the person to `/oauth/authorize` — a page that names the client and where it sends them
  back, takes their username and password through the login screen's own brakes
  (`api/_login.js`), and lets them choose **Read and change** or **Read only**. PKCE S256 is
  required; a code lives five minutes and is burned on first use; redirects must be registered
  exactly (https, an app's own scheme, or http to loopback on any port). The grant is one
  `api_tokens` row (`kind = 'oauth'`): the access token lasts a day and both it and the refresh
  token rotate in place on each refresh; the refresh token lapses after 90 days unused.
  `/oauth/revoke` (RFC 7009) ends it.

  Anyone may register a client, which shapes the rest. The approval page never redirects before
  the person acts — every bad request is shown on the page — so this domain cannot be used to
  bounce a browser anywhere. App schemes are an allow-list (known MCP apps, or reverse-DNS form),
  never a ban-list. A client may call itself "Claude": the page says where access goes in its
  heading and flags any destination it does not know, and names lose invisible and direction
  characters. The approval POST takes exactly `application/json`, from this origin only. A
  refresh token or a code presented a second time ends the grant made from it (migration
  `041` keeps the replaced refresh hash, and the grant each code became), so a thief who
  replays one loses it too. Registrations nobody finished within a week are swept.

An OAuth token works only at `/mcp`: its prefix is not `8legs_pat_`, so the CLI endpoints'
`checkAuthOrToken` never takes it. A read-only grant is offered only the read-only tools and is
refused the others. Connected AIs are listed in Settings → Access tokens (`/api/tokens` returns
`kind` and `scope`), marked as such, with **Disconnect**; a password change or reset revokes them
with every other token.

Apply `040` and `041` **before** deploying the code: `/api/tokens` and `/mcp` read their columns.
`npm run probe:mcp` covers the protocol, the catalogue, the access rules through the real
endpoints, and the OAuth flow end to end.

## Agents as code

An agent can be edited in an editor instead of the browser. `npx @8legs/cli
pull <agent>` writes it to a folder — `config.json`, `prompt.md`, a directory
per skill and per tool — and `8legs push` sends it back. The agent editor has
the exact pull command for the agent on screen.

Each agent also gets a private GitHub repository, made the first time someone
pulls it. A `git push` to it is applied the same as `8legs push`: the webhook
validates the pushed tree and, if it holds together, makes it live. If it does
not, the commit is marked failed on GitHub and the agent stays on the last
commit that worked — git has already accepted the push, so declining to run it
is the only honest answer.

Editing in the browser writes to a **draft**, not to the live agent, and the
bar above the tabs is where you publish it. Branches beyond that are
experiments: each can take a share of real conversations, drawn once per
conversation so nobody's agent changes personality halfway through.

### Environment

| Variable | What it is for |
|---|---|
| `GITHUB_AGENTS_TOKEN` | fine-grained token on the agents organisation, with Administration and Contents write |
| `GITHUB_AGENTS_ORG` | the organisation the repositories live in |
| `GITHUB_WEBHOOK_SECRET` | signs webhook deliveries; without it nothing incoming is trusted |

All three are optional. Without them the CLI still works and no repository is
made — only the git half is off.

### Probes

`npm run probe` runs everything under `probes/`. It is the substitute for a
test framework in the two places that have none: `agentforge.html` has no
build step and fails as a blank screen, and a bug in the file converter
deletes fields from a live agent.

Several probes lift source straight out of `agentforge.html` and run it, so a
boundary comment they slice on is load-bearing — inserting code between two of
those markers silently changes what a probe is testing.
