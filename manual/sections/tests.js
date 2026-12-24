export default {
  id: 'tests',
  label: "Testing",
  title: "Testing and manual tests",
  tab: 'manual tests',
  where: '[[AI Agents]] › open an AI Agent › [[Test]] (top right), and its [[Manual tests]] tab',
  who: 'Anyone who can see the AI Agent',
  keywords: ['test', 'try', 'chat with the agent', 'debug', 'test chat', 'transcript', 'recording', 'בדיקה', 'לבדוק', 'צאט בדיקה', 'שיחת בדיקה', 'הקלטה', 'לנסות את הסוכן'],
  about: `There are two ways to talk to an agent, and they are not the same thing:

- [[Test]] **on the AI Agents screen** — a real conversation. It runs on the server through the same channel the widget uses, is routed to a branch by traffic share, and is saved in [[Interactions]] like any other conversation.
- [[Test]] **inside the editor** — a manual check against the settings on screen, including the branch you are currently on, publishing nothing. Saved under [[Manual tests]].

The manual one is what shows tool calls, skill switches and response times — it runs in the browser, so it can show what happens along the way.

### What you see in the chat

- **Tool calls** — each one with the parameters sent and the result returned
- **Skill switches** — a card with the skill’s name and description
- **Response times** — how long each answer took, in milliseconds
- **DLP masking** — a masked message is marked as such

### History — the Manual tests tab

Every test conversation is saved on the server automatically, after each turn, so closing a tab halfway does not lose the run. The clock icon in the chat header lists them, and exactly those conversations appear on the agent’s [[Manual tests]] tab — with search across every transcript, the duration, and a delete. A saved conversation shows the skill it switched to and every tool it ran, above the answer they led to; click a tool to see what it was given and what it returned.

A **voice test** is recorded, both sides. Open it on the Manual tests tab to listen to it: click the time of a message to play from there. The recording is kept for 30 days, then only the text is. Whoever can see the agent can listen to its tests.

They do **not** appear in [[Interactions]], deliberately: that is where real end-user conversations through the widget or WhatsApp live, and these are yours with your own agent.

**Every assistant reads them.** The tool, skill and base-prompt assistants are given the recent runs as context, and the platform assistant can ask for them itself through \`get_test_conversations\`. So you can tell the assistant “it answered wrong, fix it” without pasting the conversation.

> **Careful:** Every conversation starts from nothing — an agent does not remember earlier ones. Anything that must always be available belongs in the prompt or the knowledge base.`,
  tasks: [
    {
      id: 'test-chat',
      title: 'Try the draft in a test chat',
      steps: `1. Open the AI Agent and press [[Test]] at the top right. The chat talks to the branch you are on (main unless you switched), with every unpublished change.
2. Write in [[Message…|הודעה…]] and send. Each answer shows the tools it ran (press one to see what it was given and returned), any skill it switched to, and how long it took.
3. To force a skill, write #SkillName; to call a tool yourself, write @toolName.
4. To talk out loud instead, press the microphone ([[Voice call|שיחה קולית]]); [[Back to typing|חזרה להקלדה]] returns.
5. Close it with ✕. The conversation is already saved in [[Manual tests]].`,
    },
    {
      id: 'live-test',
      title: 'Have a real conversation with the published agent',
      steps: `1. Open [[AI Agents]] and press [[Test]] on the AI Agent's card.
2. Talk to it. This goes through the live channel, exactly as a customer would, and is saved in [[Interactions]], not in Manual tests.`,
    },
    {
      id: 'history',
      title: 'Read, search or listen to earlier test conversations',
      steps: `1. Open the AI Agent › [[Manual tests]].
2. Type in [[Search every test conversation…|חיפוש בכל שיחות הבדיקה…]] to search every transcript.
3. Press a conversation to open it. A voice test shows [[Recording|הקלטה]]: press play, or the time of a message to play from there. Recordings are kept 30 days.
4. In the test chat itself, the clock ([[Chat history]]) lists the same conversations.`,
    },
    {
      id: 'fix-with-assistant',
      title: 'Ask the assistant to fix what went wrong in a test',
      steps: `1. Run the test that went wrong.
2. Open the building assistant in the AI Agent (see [The building assistant](#building-assistant)) and write: “In my last test it answered wrong about X. Fix it.” It reads your recent tests itself, so there is nothing to paste.
3. Look over what it changed, test again, and publish.`,
    },
    {
      id: 'delete',
      title: 'Delete a test conversation',
      steps: `1. Open the AI Agent › [[Manual tests]].
2. Press the bin ([[Delete]]) on its row and confirm [[Delete this test conversation?|למחוק את שיחת הבדיקה הזאת?]]`,
    },
  ],
};
