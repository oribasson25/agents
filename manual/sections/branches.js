export default {
  id: 'branches',
  label: "Publishing & branches",
  title: "Drafts, publishing and branches",
  where: '[[AI Agents]] › open an AI Agent › the bar at the top, and the branch chip under its name',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['publish', 'go live', 'draft', 'discard', 'branch', 'A/B test', 'experiment', 'traffic', 'merge', 'version', 'פרסום', 'לפרסם', 'טיוטה', 'בראנץ׳', 'ניסוי', 'מיזוג', 'גרסה', 'עלייה לאוויר'],
  about: `Every change to an AI Agent — its prompt, skills, tools, knowledge links, voice, analysis, everything in its tabs — lands on a **draft** first. Customers keep talking to the live version until you publish. While there are unpublished changes, a yellow bar at the top of the editor says [[Unpublished changes. The live AI Agent still answers from the previous version.|שינויים שלא פורסמו. ה-AI Agent החי עדיין עונה מהגרסה הקודמת.]] with [[Publish|פרסם]] and [[Discard draft|בטל טיוטה]].

A few things are live at once and are not part of the draft: tags, the WhatsApp number, phone numbers, and the organization’s shared tools and global variables.

### Branches

A **branch** is a second version of the AI Agent, to try something without touching the live one (main) — a warmer tone, another model, a new skill. The chip under the agent’s name shows which version you are looking at; open it to switch, start one, or send it a share of real conversations to run an experiment. A conversation’s branch is drawn on its first message and stays with it, so nobody sees the agent change mid-conversation. When a branch does better, merge it into main.

The [[Test]] button always talks to the version you are looking at.`,
  tasks: [
    {
      id: 'publish',
      title: 'Publish your changes (make them live)',
      steps: `1. Open the AI Agent. If it has unpublished changes, the yellow bar shows at the top.
2. Test them first with [[Test]] (see [Try the draft](#tests/test-chat)).
3. Press [[Publish|פרסם]] on the bar. Customers on every channel get the new version from their next conversation.`,
    },
    {
      id: 'discard',
      title: 'Throw away unpublished changes',
      steps: `1. Open the AI Agent and press [[Discard draft|בטל טיוטה]] on the yellow bar.
2. Confirm [[Discard the draft and go back to the live version? The unpublished changes are deleted.|לבטל את הטיוטה ולחזור לגרסה החיה? השינויים שלא פורסמו יימחקו.]] The editor shows the live version again.`,
    },
    {
      id: 'new-branch',
      title: 'Start a branch to try a change',
      steps: `1. Open the AI Agent and press the branch chip under its name ([[Switch branch|החלף בראנץ׳]]).
2. Press [[New branch|בראנץ׳ חדש]] and write a name, like warmer-tone.
3. You are now on the branch: edit anything; main does not move. [[Test]] talks to the branch.
4. To go back, open the chip and press main.`,
    },
    {
      id: 'experiment',
      title: 'Send a share of real conversations to a branch (A/B test)',
      steps: `1. Open the AI Agent and press the branch chip under its name.
2. Next to the branch, type how much of the traffic it gets in [[% of conversations|% מהשיחות]] (for example 20) and click away. main gets the rest.
3. Compare the two in [[Interactions]] and [Dashboards](#dashboards).
4. To end it, press [[Stop experiments|עצור ניסויים]]: every new conversation goes back to main, and those already running finish where they are.`,
    },
    {
      id: 'merge',
      title: 'Merge a branch into main',
      steps: `1. Open the AI Agent, switch to the branch with the branch chip, and press [[Merge to main]] at the top right.
2. Read what would change, field by field: prompt, [[Skills|סקילים]] and [[Tools|כלים]] [[added|נוסף]], [[removed|נמחק]] or [[changed|שונה]].
3. Press [[Merge and go live|מזג והפעל]]. main now has the branch's version, live.`,
    },
    {
      id: 'delete-branch',
      title: 'Delete a branch',
      steps: `1. Open the AI Agent and press the branch chip under its name.
2. Press the bin next to the branch and confirm with [[Delete branch|מחק בראנץ׳]]. Conversations it was taking go back to main; main is untouched.`,
    },
  ],
};
