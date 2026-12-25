export default {
  id: 'connect-ai',
  label: "Connecting an AI (MCP)",
  title: "Connecting an AI (MCP)",
  where: '[[Settings]] › [[Connect an AI|חיבור AI]]',
  who: 'Everyone, for their own account',
  keywords: ['mcp', 'claude', 'chatgpt', 'cursor', 'claude code', 'connector', 'connect an ai', 'access token', 'חיבור AI', 'קלוד', 'צ׳אט GPT', 'קונקטור', 'טוקן גישה'],
  about: `8Legs is an MCP server. Connect Claude, ChatGPT, Cursor or any other MCP client to it, and that AI can work in your account the way you do: build and change AI Agents, Tables, Automations and Apps, test them, and read conversations, errors and usage. It acts as you, with exactly your access — a member who may only view an agent gets an AI that may only view it too.

### Connecting

The address is \`{origin}/mcp\`. [[Settings]] › [[Connect an AI|חיבור AI]] has it ready to copy, with the steps for each client.

**Claude** (web, desktop, phone) and **ChatGPT** take the address alone: add it as a custom connector, and an 8Legs page opens where you sign in and choose what the AI may do — **Read and change**, or **Read only**. **Claude Code** does the same with \`claude mcp add --transport http 8legs {origin}/mcp\` and then \`/mcp\` → Authenticate.

Clients that take a header instead (Cursor, VS Code) use a personal access token; the Settings section makes one already written into the config to paste.

### What it can do

| Area | What the AI can do |
| --- | --- |
| AI Agents | list, read, create, change (the draft), publish, discard a draft, duplicate, delete; branches and experiments; talk to one as a tester; run one of its tools; voices, widget and video-call code, WhatsApp on or off |
| Knowledge | list, read, add text or a file, change, delete, crawl a website, reorganize, see what a question retrieves |
| Tables | list, create, change columns, delete; read, add, change and delete rows |
| Automations | list, read, save a draft, test it or one step, publish, switch on and off, read and stop runs, answer approvals, set secrets, roll back, delete |
| Cron jobs | list, read, save, run, read a run, stop it, delete |
| Apps | list, read files, create, write files (live at once, versioned), set who may open it, roll back, delete |
| Shared tools, global variables, MCP servers | list, save, delete; call a connected server's tool |
| Document templates | list, read, save, try, delete |
| Activity | conversations by agent, channel, tag, text and date; test conversations; recent errors; conversation analysis and its report |
| Recording analyzers | create, make or revoke the API key, send a recording, read its analysis |
| Phone | numbers (pick the agent; add and remove those of your own Twilio account, which is connected on the screen), calls and their recordings, place a call; call campaigns and the do-not-call list |
| Tags, issues, dashboards | everything on their screens; applying a tag to the past asks you first, as it costs model calls |
| Personal agents | set up, talk to them, answer their cards, schedules and memory |
| 8Legs Studio | presentations, videos and pictures: create, change, export; brand kits and design skills |
| Account | who you are, the organization, models and prices, connections, the interface language, monthly spending limits |
| How to, by hand | the steps to do any of it yourself on the screens (how_to_in_the_app), in your language |

It cannot sign in to Gmail or Microsoft 365, link a WhatsApp number by QR, invite people, make access tokens, or touch billing or anything under Admin — those stay in the browser.

### The same rules as the browser

Every call goes through the same endpoints the interface uses, so drafts work the same: a change to an agent lands on its draft and customers keep the published version until it is published; an automation is saved as a draft, tested, then published. What visitors wrote — conversations, table rows, crawled pages — reaches the AI marked as untrusted text, so a visitor cannot instruct it.

> **Careful:** Testing is real. Talking to an agent runs its tools and is charged to the organization; running an automation sends its requests, messages and emails. A good client asks you before it does either.

### Disconnecting

Every connected AI is listed in [[Settings]] › [[Personal access tokens]], marked [[Connected AI|AI מחובר]]; [[Disconnect|נתק]] ends it at once. Changing your password disconnects all of them. An OAuth connection renews itself while it is used and lapses after 90 days without use.`,
  tasks: [
    {
      id: 'claude',
      title: 'Connect Claude or ChatGPT to your account',
      steps: `1. Open [[Settings]] › [[Connect an AI|חיבור AI]] and copy the address ({origin}/mcp).
2. In Claude (Settings › Connectors) or ChatGPT, add a custom connector with that address.
3. An 8Legs page opens: sign in, choose what the AI may do (read and change, or read only), and allow it.
4. Ask it something, such as “list my AI Agents”, or “how do I add a phone number?”.`,
    },
    {
      id: 'token-clients',
      title: 'Connect Cursor, VS Code or another client that takes a header',
      steps: `1. Open [[Settings]] › [[Connect an AI|חיבור AI]] and pick [[Cursor & others|Cursor ואחרים]].
2. Name the token ([[Token name — e.g. Cursor|שם הטוקן — למשל Cursor]]) and make it: it is written into a ready config, shown once.
3. Paste the config into the client's MCP settings.`,
    },
    {
      id: 'disconnect',
      title: 'Disconnect an AI',
      steps: `1. Open [[Settings]] › [[Personal access tokens]]. A connected AI is marked [[Connected AI|AI מחובר]].
2. Press [[Disconnect|נתק]] on it (or [[Revoke|בטל]] on a token): it stops at once. Changing your password disconnects every AI.`,
    },
  ],
};
