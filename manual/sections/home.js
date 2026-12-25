export default {
  id: 'home',
  label: 'Home',
  title: 'Home — the chat',
  screen: 'home',
  where: 'Sidebar › [[Home]] (the first screen after signing in)',
  keywords: ['chat', 'build by asking', 'interview', 'בית', 'צאט', 'שיחה', 'לבנות'],
  about: `The first thing you see after signing in is a conversation, not a list: a greeting and one field. What you type there goes to the platform assistant, which builds and changes things in your account for real (AI Agents, automations, apps and tables), answers questions about them, and reads what happened in conversations.

### The interview — when you ask for a new AI Agent

Whenever you ask for a new AI Agent, in any wording, the conversation turns into an interview: one question at a time — what the agent should do and for whom, which language it speaks, where its answers come from, and which channel it lives on. As soon as there is enough to go on it creates the agent mid-conversation and keeps refining it from there.

### No interview — questions and changes

A question about the platform, or a change to something that already exists, does not start an interview: it answers or acts in a single turn. “Make it friendlier” is a change, not a new agent. Anything it is about to change, it asks you first.

### Answer buttons

When the assistant asks a question with a few sensible answers, they appear as buttons under its message. Press one, or type your own.

### The card that fills in

Beside the conversation sits a card for the AI Agent being built in it: name, role, language, skills, tools, knowledge and channel, each ticked as it fills, with [[Open in editor]] and [[Test in chat]]. It appears only when there is something to show.

### Earlier conversations

Every conversation is saved after each turn and listed under [[Recent chats|שיחות אחרונות]] in the sidebar. Clicking one opens it on Home and carries on.

> **Careful:** Until the organization's admin has chosen where the models come from (see [Choose where the models come from](#settings/models)), nothing can be sent: the field is locked and the screen says so.`,
  tasks: [
    {
      id: 'build-by-asking',
      title: 'Build an AI Agent, automation, app or table by asking',
      keywords: ['create', 'new agent', 'בנה לי', 'ליצור'],
      steps: `1. Press [[Home]] in the sidebar.
2. Type what you want to happen in the field, in your own words (for example “an AI Agent that answers customers on WhatsApp about orders”), or press one of the suggestions under it. Press Enter.
3. Answer the assistant's questions, one at a time. Where it offers buttons, press one or type your own answer.
4. It creates the thing mid-conversation. For an AI Agent, the card beside the chat fills in as it goes.
5. Press [[Test in chat]] on the card to talk to it, or [[Open in editor]] to see and change everything it wrote: see [AI Agents](#agents).`,
    },
    {
      id: 'change-something',
      title: 'Ask for a change to something you already have',
      keywords: ['edit', 'change', 'fix', 'לשנות', 'לתקן'],
      steps: `1. On Home, under the field, find the line [[Or about something you already have: pick it, then say what to change or check]] and press the AI Agent, automation, app or table it is about.
2. The field now reads [[About]] that item. Type what should change or be checked, and press Enter.
3. The assistant asks before it changes anything. Changes to an AI Agent land on its draft: customers keep talking to the published version until you publish (see [Publish a draft](#branches/publish)).
4. Press [[Not about anything in particular]] to take the item off the field.`,
    },
    {
      id: 'new-chat',
      title: 'Start a new conversation, or go back to an earlier one',
      keywords: ['history', 'previous', 'היסטוריה', 'שיחה קודמת', 'שיחה חדשה'],
      steps: `1. To start fresh, press [[New chat|שיחה חדשה]] at the top of Home, or the + beside [[Recent chats|שיחות אחרונות]] in the sidebar.
2. To go back to an earlier one, press it under [[Recent chats|שיחות אחרונות]]. It opens on Home and carries on where it stopped.
3. For older ones, and the conversations of every other assistant, press [[All conversations →|כל השיחות →]] under that list (see [The platform assistant](#assistant)).`,
    },
    {
      id: 'open-studio',
      title: 'Open 8Legs Studio from Home',
      steps: `1. On Home, press the [[8Legs Studio]] card in the corner.
2. See [8Legs Studio](#studio).`,
    },
  ],
};
