export default {
  id: 'mcp-servers',
  label: "MCP servers",
  title: "MCP servers",
  screen: 'mcp',
  where: '[[Build|בנייה]] › [[MCP]]',
  who: 'Everyone sees the list; only the organization’s admin connects and changes servers',
  keywords: ['mcp', 'model context protocol', 'connect a server', 'linear', 'notion', 'github', 'stripe', 'oauth', 'שרת MCP', 'שרתי MCP', 'חיבור שרת', 'כלים חיצוניים'],
  about: `An MCP server offers tools over the Model Context Protocol: Linear, Notion, GitHub, Stripe, your CRM’s, or one your team wrote. Connect it once under [[MCP]] (in the sidebar, under [[Build|בנייה]]), and its tools reach the organization’s AI Agents, automations, cron jobs and apps. Everyone in the organization sees the list and its tools; only the admin connects, changes and removes servers.

### Connecting one

- **Address** — its http(s) address, usually ending in \`/mcp\` (Streamable HTTP) or \`/sse\` (the older HTTP+SSE). Automatic tries the first, then the second. A server that runs on a computer (stdio, \`npx …\`) cannot be reached from here: it needs an address.
- **No sign-in** — for open servers.
- **Key in headers** — headers such as \`Authorization: Bearer …\` or \`x-api-key\`. Values are encrypted and never shown again; \`{{vars.NAME}}\` puts in one of your **Global variables**, secret ones too.
- **Sign in (OAuth)** — the admin goes once to the server’s own sign-in page, as the account its tools act as. 8Legs registers itself with the server when it allows that (or uses a client ID you give it), keeps the sign-in encrypted and renews it by itself.

Saving checks the server and lists its tools. [[Check again|בדיקה חוזרת]] reads them anew after the server changed. [[Try|ניסיון]] runs one tool for real, with arguments as JSON.

### Where they reach

- **AI Agents** — in an agent’s **Tools** tab, under MCP servers, turn a server on and leave out any of its tools. The agent calls them as \`server__tool\` on every channel (widget, WhatsApp, voice and phone calls, apps, tests). Up to 80 tools from all servers together; an agent’s own tool of the same name wins.
- **Automations** — the **MCP tool** step.
- **Cron jobs** — \`legs.mcp("Linear", "create_issue", {"title": "…"})\`.
- **Apps and other AIs** — through the platform’s own MCP: \`call_mcp_tool\`.

> **Careful:** Every tool runs as the account the server was connected with, for everyone in the organization who can reach it. Connect with an account that has only the access your agents and automations need, and leave out tools an agent should never use.

### From an AI (MCP)

\`list_mcp_servers\`, \`get_mcp_server\`, \`save_mcp_server\`, \`refresh_mcp_server\`, \`delete_mcp_server\` and \`call_mcp_tool\` do the same. A header’s value or a sign-in is never read back. Signing in with OAuth happens in the browser, on the MCP screen.`,
  tasks: [
    {
      id: 'connect',
      title: 'Connect an MCP server',
      who: 'The organization’s admin',
      steps: `1. Open [[MCP]] and press [[Connect a server|חיבור שרת]].
2. Write its [[Name|שם]] (Linear) and its [[Address|כתובת]] (usually ending in /mcp or /sse).
3. Under [[How it signs in|איך הוא מתחבר]], choose:
   - [[No sign-in|בלי התחברות]] for an open server;
   - [[Key in headers|מפתח ב-headers]], and write the [[Header]] (Authorization) and its [[Value|ערך]] (Bearer …), or {{vars.NAME}} for one of your global variables;
   - [[Sign in (OAuth)|התחברות (OAuth)]] to sign in on the server's own page.
4. [[More settings|עוד הגדרות]] holds the [[Transport|פרוטוקול]] and your own OAuth client, if the server needs them.
5. Press [[Connect|חיבור]] (for OAuth, [[Save and sign in|שמירה והתחברות]] and sign in on the page that opens). It checks the server and lists its tools.
6. Give it to an AI Agent: see [Give an AI Agent an MCP server's tools](#tools/mcp).`,
    },
    {
      id: 'try',
      title: 'Try one of a server’s tools',
      steps: `1. Open [[MCP]] and, on the server, press the link that shows its tools.
2. Press [[Try|ניסיון]] on a tool, write the [[Arguments (JSON)|ארגומנטים (JSON)]] and press [[Run|הרצה]]. It runs for real, as the account the server was connected with.`,
    },
    {
      id: 'refresh',
      title: 'Read a server’s tools again, or sign in again',
      who: 'The organization’s admin',
      steps: `1. Open [[MCP]].
2. After the server changed, press [[Check again|בדיקה חוזרת]] on it.
3. If it says [[The sign-in stopped working: sign in again.|ההתחברות הפסיקה לעבוד: צריך להתחבר מחדש.]], press [[Sign in again|התחברות מחדש]].`,
    },
    {
      id: 'edit-remove',
      title: 'Change, switch off or remove a server',
      who: 'The organization’s admin',
      steps: `1. Open [[MCP]] and press [[Edit|עריכה]] on the server to change its address or keys. Untick [[On|פעיל]] to stop every AI Agent and automation from using it for now. Press [[Save|שמירה]].
2. To remove it, press [[Remove|הסרה]] and confirm. AI Agents lose its tools, and MCP steps that used it fail.`,
    },
  ],
};
