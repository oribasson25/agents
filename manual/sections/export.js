export default {
  id: 'export',
  label: "Export",
  title: "Export and embedding (AI Agent tab)",
  tab: 'export',
  where: '[[AI Agents]] › open an AI Agent › [[Export]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['widget', 'embed', 'website', 'iframe', 'chat bubble', 'floating button', 'snippet', 'IDE', 'CLI', 'וידג׳ט', 'הטמעה', 'אתר', 'בועת צ׳אט', 'קוד הטמעה'],
  about: `The [[Export]] tab produces ready-made embed code, with a live preview of the widget.

### What you can style

- Title, primary colour and header colour
- The placeholder text in the input
- Height and corner radius

### Two ways to embed

- [[Inline iframe]] — fixed in the page
- [[Floating Button]] — a script that adds a bubble in the corner, opening and closing, with the agent’s avatar

### What happens behind it

The widget talks to a public endpoint for that agent. It returns only what is needed to render — the name, the avatar and the opening message — and never the keys or the configuration. The agent answers server-side with its own key, including tools, knowledge and DLP, and every conversation is saved and shows up in Interactions as channel \`Widget\`.

> **Careful:** The widget is open to anyone who reaches the page you embedded it on, and every conversation counts against your organization’s usage. Do not embed an agent on a busy public page without watching Interactions.`,
  tasks: [
    {
      id: 'widget',
      title: 'Put the AI Agent on your website as a chat bubble',
      steps: `1. Open the AI Agent › [[Export]].
2. Choose [[Floating Button]] (a bubble in the corner) or [[Inline iframe]] (a chat box fixed in the page).
3. Set the [[Widget Title]], [[Accent Color]], [[Title Text Color]], [[Border Radius]], [[Widget Height]] and [[Placeholder Text]]. The [[Live Preview]] shows each change.
4. Press [[Copy Floating Button Code]] (or [[Copy iframe Code]]) and paste it into your site: the floating button just before </body>, the iframe where the chat should appear.
5. Make sure the AI Agent is published: the widget always talks to the published version. Its conversations appear in [[Interactions]] as Widget.`,
    },
    {
      id: 'local-ide',
      title: 'Work on the AI Agent from your own code editor',
      steps: `1. Open the AI Agent and press [[Build on local IDE]] at the top.
2. Under [[Install|התקנה]], copy and run npm i -g @8legs/cli (Node 18 or newer), then npx @8legs/cli login.
3. Under [[Token|טוקן]], write a name in [[Token name — e.g. laptop|שם הטוקן — למשל laptop]], press [[Create token|צור טוקן]] and copy it: it is never shown again. Paste it where the login asks.
4. Under [[Pull the AI Agent|משיכת ה-AI Agent]], copy and run the command. You get a folder with the prompt, the skills and the tools; 8legs push sends your changes back to the draft. See [The 8Legs CLI](#cli).`,
    },
  ],
};
