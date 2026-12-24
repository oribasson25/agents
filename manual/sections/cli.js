export default {
  id: 'cli',
  label: "Editing from an IDE",
  title: "Editing from an IDE (CLI)",
  where: 'A terminal on your computer; the token from [[Settings]] › [[Personal access tokens]]',
  who: 'Anyone who may edit what they pull',
  keywords: ['cli', 'terminal', 'command line', 'ide', 'vs code', 'cursor', 'git', 'github', 'pull', 'push', 'npm', 'טרמינל', 'שורת פקודה', 'גיט', 'עורך קוד'],
  about: `The same agent you edit in the interface can be pulled into a folder, edited in your own editor, and pushed back. Every agent also has a private GitHub repo, and a \`git push\` to it runs exactly what \`8legs push\` runs.

### Installing

\`\`\`
npm i -g @8legs/cli     # then 8legs <command> from any folder
npx @8legs/cli <command>   # without installing anything
\`\`\`

Needs Node 18 or later. The package has no dependencies.

### Signing in

Make a token under [[Settings]] › [[Personal access tokens]]: give it a name you will recognise (the machine, the environment) and press create. It is shown once — the server keeps only its hash, and the name is what tells you which one to revoke.

\`\`\`
8legs login
8legs list
\`\`\`

### Every command

| Command | What it does |
| --- | --- |
| \`login\` | stores a token. --token <t> skips the paste |
| \`logout\` | deletes the stored token |
| \`whoami\` | which installation you are signed in to, and how many agents are there |
| \`list\` | your agents, with the id of each |
| \`pull <agent>\` | downloads one into a folder. By id or by name |
| \`pull\` | refreshes the folder you are standing in |
| \`status\` | what differs locally, and whether the agent moved on the platform |
| \`diff [file]\` | the changes themselves, line by line |
| \`validate\` | checks the folder before a push |
| \`push\` | sends the changes |
| \`open\` | opens the agent in a browser |
| \`git\` | points the folder’s origin at the agent’s repo |
| \`branches\` | the branches, and each one’s share of conversations |
| \`branch <name>\` | opens a branch and moves the folder onto it |
| \`checkout <name>\` | switches the folder to another branch |
| \`merge [name]\` | applies the branch to main — that is, makes it live |
| \`traffic <name> <%>\` | sends a share of real conversations to a branch |
| \`traffic --stop\` | everything goes back to main |
| \`apps\` | your apps, with the slug of each |
| \`pull --app <app>\` | downloads an app into a folder. By slug, id or name |
| \`versions\` | in an app folder: its versions, and which one is live |
| \`rollback <n>\` | in an app folder: makes an earlier version live again |
| \`automations\` | your automations, and which are live |
| \`pull --automation <name>\` | downloads an automation’s draft into a folder. By name or id |
| \`run\` | in an automation folder: runs the draft once and prints what every step returned |
| \`publish\` | in an automation folder: makes the draft what its trigger fires |

### Flags

- \`--branch <name>\` — pull a branch instead of main
- \`--dir <path>\` — which folder to pull into
- \`--force\` — lets a pull or checkout overwrite local changes
- \`--publish\` — with \`push\` in an automation folder: publish as well
- \`--input <json>\` — with \`run\`: what to hand the trigger
- \`--host <url>\` — a different installation of the platform
- \`--token <token>\` — sign in without a prompt

### What the folder holds

\`\`\`
config.json              identity, channels, data masking
prompt.md                the base prompt
skills/<name>/skill.json why the skill, and which of its tools
skills/<name>/prompts/skill.md   its instructions
tools/<name>/tool.json   parameters, packages, environment variable names
tools/<name>/run.py      the code
AGENTS.md                how to edit this agent — for Claude Code
.8legs/lock.json         id, branch, version
\`\`\`

> **Careful:** Do not change an \`id\` in any file. That is how the platform recognises something it already has — changing one deletes a skill and creates another in its place.

### What is not in the folder

- **Secrets.** WhatsApp tokens and tools’ environment values stay on the platform. \`config.json\` refers to them as \`{{global.NAME}}\`; do not replace a reference with a real value, push ignores it.
- **Knowledge documents.** They have a lifecycle of their own — upload, chunking, indexing — and a crawl of several hundred pages has no business being a commit.

### Working with git

\`\`\`
8legs pull <id>
8legs git                # points origin at the agent's repo
# edit, then
git add -A && git commit -m "…" && git push
\`\`\`

The repo is created on the first pull. A commit that passes validation is marked ✓ on GitHub and goes live; one that fails is marked ✗ with the reason, **and the live agent does not move**. Git has already taken the push, so it cannot be rejected — only left unapplied.

### Branches and routing conversations

\`\`\`
8legs branch warmer-tone      # opens a branch and switches to it
# edit and push — main does not move
8legs traffic warmer-tone 20  # 20% of real conversations go to it
8legs branches                # see the split
8legs merge warmer-tone       # make it everyone's
8legs traffic --stop          # or send everything back to main
\`\`\`

A conversation’s branch is drawn once, on the first message, and stays with it. Nobody sees the agent change mid-conversation.

### When a push is rejected

- **“The AI Agent changed on the platform”** — somebody edited it in the interface. \`8legs pull\` takes their version; redo your edit and push again. Nothing was written.
- **A file that would not parse** — again, nothing was written. A push is all or nothing: broken JSON cannot leave a live agent half updated.

> **Tip:** An edit in the interface goes into a **draft**, not into the live agent — the bar at the top of the editor is what publishes it. In the CLI that draft is a branch called \`draft\`.

### Apps work the same way

An app is pulled, edited and pushed with the same commands, and has a GitHub repo of its own. See [Apps](#apps) for what its folder holds.

\`\`\`
8legs apps
8legs pull --app leads-desk
# edit, then
8legs push                 # live at once, and kept as a version
8legs versions
8legs rollback 3           # make version 3 live again
\`\`\``,
  tasks: [
    {
      id: 'setup',
      title: 'Install the CLI and sign in',
      steps: `1. With Node 18 or newer, run npm i -g @8legs/cli (or put npx @8legs/cli before each command).
2. Open [[Settings]] › [[Personal access tokens]], name a token and press [[Create token|צור טוקן]]. Copy it: it is shown once.
3. Run 8legs login and paste it. 8legs list shows your AI Agents.`,
    },
    {
      id: 'pull-push',
      title: 'Edit an AI Agent in your editor and send it back',
      steps: `1. Run 8legs pull "<agent name or id>". A folder is made with its prompt, skills, tools and config.
2. Edit the files. 8legs status and 8legs diff show what changed; 8legs validate checks it.
3. Run 8legs push. Pushed to main, the agent is live with it at once; to try a change first, run 8legs branch <name> before pushing (main does not move) and 8legs merge when it is right.`,
    },
    {
      id: 'git',
      title: 'Work on an AI Agent with git',
      steps: `1. In the pulled folder, run 8legs git: its origin points at the agent's own GitHub repo.
2. Commit and git push. A commit that validates is marked ✓ and goes live; one that fails is marked ✗ with the reason, and the live agent does not move.`,
    },
  ],
};
