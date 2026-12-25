export default {
  id: 'assistant',
  label: 'The platform assistant',
  title: 'The platform assistant and its history',
  screen: 'assistant',
  where: 'Home; [[Assistant|אסיסטנט]] in the bar across the top of every other screen; the history under [[All conversations →|כל השיחות →]] in the sidebar',
  keywords: ['assistant', 'ai help', 'history', 'אסיסטנט', 'עוזר', 'היסטוריה'],
  about: `The same assistant appears in two places: [[Home]], where it is a full-screen conversation, and [[Assistant|אסיסטנט]] in the bar across the top of every other screen (or ⌘K, then a question). [[Build with the assistant]] at the top of [[AI Agents]] goes to Home with the question already typed. It is not an agent you are building: it operates the platform for you, with your access, and does things rather than pointing at buttons — though it will also explain how to do anything yourself.

### What it does

- Builds a new AI Agent from scratch: prompt, skills, Python tools and an opening message
- Changes an existing one: improves a prompt, adds or fixes a skill, writes a tool, runs it and fixes it against the error
- Creates tables and reads or writes their rows, saves and tests automations, writes apps
- Answers questions about the platform, and explains the clicks to do something by hand
- Pulls up what happened in conversations, by agent, channel or search term, and reads the recent errors before guessing what broke
- Deletes an AI Agent, after asking in the chat and a browser confirmation

Everything it changes, it asks you first, in the browser. Every tool call is shown in the conversation with what it was given and what came back.

### What it cannot do

Connect Gmail, Microsoft 365 or WhatsApp, or upload a file from your computer. Those need you in the interface, and it says where.

### The history

[[All conversations →|כל השיחות →]], below [[Recent chats|שיחות אחרונות]] in the sidebar, keeps every conversation with all three assistants: the platform one, the one that writes a tool, and the one that writes a skill (both inside the AI Agent editor). Open one to read it whole, with every tool call and a mark on what was [[written to the editor|נכתב לעורך]].

> **Tip:** The history earns its keep when you want the code or prompt an assistant wrote you last week, and to see exactly what it changed.`,
  tasks: [
    {
      id: 'open-beside',
      title: 'Open the assistant beside a screen',
      steps: `1. On any screen but Home, press [[Assistant|אסיסטנט]] at the right of the bar across the top.
2. Type a question or a request and press Enter. [[New chat|שיחה חדשה]] at its top starts over.
3. Press [[Assistant|אסיסטנט]] again to fold it away.`,
    },
    {
      id: 'from-agents',
      title: 'Build a new AI Agent with the assistant',
      steps: `1. Open [[AI Agents]] in the sidebar.
2. Press [[Build with the assistant]] at the top.
3. Home opens with the request typed: answer the assistant's questions. See [Build by asking](#home/build-by-asking).`,
    },
    {
      id: 'history',
      title: 'Find an earlier conversation with an assistant',
      keywords: ['history', 'old chat', 'היסטוריה'],
      steps: `1. In the sidebar, under [[Recent chats|שיחות אחרונות]], press [[All conversations →|כל השיחות →]].
2. Narrow the list with the tabs: [[All]], [[Platform]], [[Tools]] or [[Skills]].
3. Type in [[Search all conversations]] to search what was said in them.
4. Press a conversation to read it whole, with every tool call.
5. [[Open AI Agent]] jumps to the AI Agent it was about.`,
    },
    {
      id: 'delete-history',
      title: 'Delete a conversation from the history',
      steps: `1. Open it under [[All conversations →|כל השיחות →]] (see [Find an earlier conversation](#assistant/history)).
2. Press [[Delete|מחיקה]] and confirm.`,
    },
  ],
};
