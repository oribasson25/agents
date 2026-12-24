export default {
  id: 'skills',
  label: "Skills",
  title: "Skills (AI Agent tab)",
  tab: 'skills',
  where: '[[AI Agents]] › open an AI Agent › [[Skills]] (the list of skills opens under it in the left rail)',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['skill', 'mode', 'flow', 'procedure', 'סקיל', 'מיומנות', 'תהליך'],
  about: `A skill is a focused mode of the agent — “check the weather”, “open a service ticket” — with a prompt of its own. The tab opens a working screen: the list of skills on one side, the prompt editor in the middle, and a settings panel on the other.

### What a skill holds

- **Name** — the exact name the agent switches by
- **Description** — *when* to use it. This is what the model reads to decide, which makes it the most important part
- **Skill prompt** — the instructions it follows while the skill is active

### How it switches

When an agent has skills, the model is given an internal tool called \`switch_skill\` taking a \`skill_name\`. It calls it when the conversation reaches that skill’s territory. In prompt text the convention is to write \`#SkillName\` with no spaces, and to call a tool, \`@tool_name\`.

Every skill is in the system prompt from the first moment, each under \`## Skill: name\` with its description above it. Knowledge is searched across all of the agent’s documents, whichever skill is active.

### The prompt editor

- \`## Heading\` adds a section; Collapse All / Expand All fold them
- **Preview** shows the prompt by section and highlights \`@tool\` and \`#Skill\`
- The character count in the corner helps keep a prompt short

> **Tip:** Several short, focused skills beat one long one. The description should answer “when”, not “what”.`,
  tasks: [
    {
      id: 'add',
      title: 'Add a skill',
      steps: `1. Open the AI Agent › [[Skills]].
2. Press [[＋ New skill]] (in the left rail under [[Skills]], or in the middle when there are none yet).
3. In the panel beside the prompt, fill in [[Name]] (the exact name it switches by, no spaces is best) and [[Description]]: when the AI Agent should use it. The description is what the model reads to decide, so make it answer “when”.
4. Write its instructions under [[Skill prompt|פרומפט הסקיל]]: the steps of the job, what to ask, which tools to call (\`@tool_name\`).
5. In the base prompt, say when to switch to it (\`#SkillName\`). Test with [[Test]], then publish.`,
    },
    {
      id: 'write-with-ai',
      title: "Have a skill's prompt written for you",
      steps: `1. Open the AI Agent › [[Skills]] and pick the skill in the left rail.
2. Press [[Ask AI|שאל AI]] beside [[Skill prompt|פרומפט הסקיל]].
3. Say what the skill should do. The skill assistant writes or changes the prompt, and its conversation is kept in the history (see [The platform assistant](#assistant/history)).`,
    },
    {
      id: 'delete',
      title: 'Delete a skill',
      steps: `1. Open the AI Agent › [[Skills]] and pick the skill in the left rail.
2. Press the bin ([[Delete skill]]) at the top of its panel and confirm.
3. Remove any \`#SkillName\` left in the base prompt, then publish.`,
    },
  ],
};
