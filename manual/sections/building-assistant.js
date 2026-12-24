export default {
  id: 'building-assistant',
  label: "Building assistant",
  title: "The building assistant",
  where: '[[AI Agents]] › open an AI Agent › [[Configuration]], [[Skills]] or [[Tools]] › [[Ask AI|שאל AI]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['ask ai', 'write the prompt', 'write code', 'fix the tool', 'generate', 'AI help', 'עזרה', 'לכתוב פרומפט', 'לכתוב קוד', 'לתקן כלי', 'שאל AI'],
  about: `Both Tools and Skills have an **Assistant** tab in the side panel, and an **Ask AI** button beside the editor that jumps to it. It is a chat that writes for you — and the result is written straight into the editor and the fields, not handed over as text to copy.

### How it works

- It uses **the account’s key and model**, with no tools and no knowledge base
- Any answer containing code or a prompt is applied at once, with an **Undo** that restores exactly what was there
- The conversation survives switching tabs, and resets when you move to a different tool or skill
- A question with no request for a change is answered without touching the editor

### What it knows about your agent

- **In a tool:** the name, description, declared parameters, packages, the *names* of the secrets, and the current code — including edits you made by hand between messages
- **In a skill:** the name, description, current prompt, the agent’s base prompt, and the real list of its tools and skills — so that every \`@tool\` and \`#Skill\` it writes points at something that exists

### What it fills in

In a tool it writes the code and also the name, description, parameters and packages. In a skill it writes the prompt and also the name and description. A skill prompt is written **in English**, except for sentences the agent is meant to say to a user word for word in another language.

The parameter list it returns replaces the whole list, so the declaration and the code always agree about \`kwargs\`.

### They can see the errors

The tool assistant is automatically given the **last run** of that tool — the inputs, whether it worked, and the full error text — and the failures recorded against it in real conversations. The skill assistant is given the agent’s failures. So after a run that fell over you can simply write “fix it”, with no traceback to paste.

### Shortcuts

- **Write it for me** — from scratch, from the name and description
- **Explain the code** / **Add steps** — an explanation, or breaking the prompt into steps
- **Add error handling** / **Tighten it** — hardening the code, or shortening the prompt
- **Review it** — a critique, and a fix

> **Tip:** Describe the job in free text (“a tool that fetches the weather for a city”) and let it fill in the name, description, parameters and code at once. A stronger model in Settings gives better code.`,
  tasks: [
    {
      id: 'write-tool',
      title: 'Have a tool written for you',
      steps: `1. Open the AI Agent › [[Tools]], and add a tool or pick one in the left rail.
2. Press [[Ask AI|שאל AI]] beside the code (or open the [[Assistant]] tab of the side panel).
3. Describe the job in plain words (“a tool that fetches the weather for a city”), or press [[Write it for me]] if the name and description already say it.
4. The code, name, description, parameters and packages are written straight into the editor. [[Undo]] under the answer puts back exactly what was there.
5. Run the tool to check it (see [Run a tool to check it](#tools/run)), then publish.`,
    },
    {
      id: 'fix-tool',
      title: 'Have a failing tool fixed',
      steps: `1. Run the tool, or let it fail in a test chat.
2. Open the tool and press [[Ask AI|שאל AI]].
3. Write “fix it”. The assistant already has the last run's inputs and error, and the failures in real conversations: nothing to paste.
4. Run it again, then publish.`,
    },
    {
      id: 'write-prompt',
      title: 'Have the base prompt or a skill’s prompt written or improved',
      steps: `1. Open the AI Agent › [[Configuration]] (the base prompt) or [[Skills]] (a skill), and press [[Ask AI|שאל AI]].
2. Say what you want, or press a shortcut: [[Write it for me]], [[Review it]], or for a skill [[Add steps]] and [[Tighten it]].
3. The prompt (and the name, description or opening message) is written into the editor. Press [[Undo]] to take it back.
4. Test and publish.`,
    },
  ],
};
