export default {
  id: 'settings',
  label: 'Settings',
  title: 'Settings',
  screen: 'settings',
  where: 'Sidebar › [[Settings]] (at the foot), or ⋯ beside your account › [[Settings|הגדרות]]',
  who: 'Everyone, for themselves; where the models come from only the organization\'s admin changes',
  keywords: ['settings', 'model', 'api key', 'language', 'theme', 'password', 'token', 'accessibility', 'הגדרות', 'מודל', 'מפתח', 'שפה', 'סיסמה', 'טוקן', 'נגישות'],
  about: `What is yours to set, in four parts (the list on the left jumps to each): [[AI models|מודלי AI]], [[Interface|ממשק]], [[Connect an AI|חיבור AI]] and [[Account|חשבון]], with your personal access tokens between the last two. The organization's usage and monthly limits are not here: they are under [[Team]] (on a personal account, [[Usage & limits]]).

### Where the models come from

Every AI Agent, automation, app and assistant of the organization runs on models from one source, which its admin chooses under [[AI models|מודלי AI]]:
- [[Your own key|מפתח משלכם]] — a Claude (Anthropic) or OpenAI API key. Under the organization's control, paid to the provider directly at its prices, free on 8Legs. It is stored encrypted and never shown again; only its last four characters are.
- [[Buy tokens from 8Legs|רכישת טוקנים מ-8Legs]] — every model on OpenRouter (Claude, GPT, Gemini, Llama and more) on one bill from 8Legs, with a monthly cap.

The source has a [[Default model|מודל ברירת מחדל]]; an AI Agent can pick another on its [[Configuration]] tab.

> **Careful:** A new organization has no source yet. Until its admin connects a key or its 8Legs tokens are turned on, no AI Agent answers on any channel and the assistants are locked; a banner says so on every screen.

### The interface

[[Language|שפה]] is English or עברית for the whole interface and every assistant, kept on your account. [[Theme|ערכת צבעים]] is [[Light|בהיר]], [[Dark|כהה]] or [[Automatic|אוטומטי]] (follows the computer), and [[Density|צפיפות]] is [[Compact|צפוף]] or [[Comfortable|נוח]]; both are kept by this browser.

### Accessibility

[[Accessibility|נגישות]] at the foot of the sidebar (or [[Accessibility options|אפשרויות נגישות]] under [[Appearance|מראה]]) opens the accessibility menu: Text size (100% to 200%), High contrast, Underline links, Readable font, Stop animations and videos, Clear keyboard focus and Large cursor, with Reset all. The choices are kept by this browser and hold on every page of 8Legs: the app, the home page and the sign-in screen. The menu also links the [[Accessibility statement|הצהרת נגישות]] and a way to report a problem by email.

From the keyboard: Tab moves between things, Enter or Space presses one, Escape closes a window and takes you back where you were. A card in a list opens from its title.`,
  tasks: [
    {
      id: 'models',
      title: 'Choose where the models come from (own key or 8Legs tokens)',
      who: "The organization's admin",
      keywords: ['api key', 'anthropic', 'openai', 'claude key', 'tokens', 'מפתח API', 'טוקנים'],
      steps: `1. Open [[Settings]] and go to [[AI models|מודלי AI]].
2. With your own key: under [[Your own key|מפתח משלכם]] pick [[Claude]] or [[OpenAI]], paste the key (from console.anthropic.com or platform.openai.com › API keys), press [[Check key|בדיקת מפתח]], choose the [[Default model|מודל ברירת מחדל]], and press [[Save and use|שמירה ושימוש]].
3. Or with 8Legs tokens: under [[Buy tokens from 8Legs|רכישת טוקנים מ-8Legs]], optionally fill in [[Amount in $ (optional)|סכום ב-$ (לא חובה)]] and a note, and press [[Request tokens|בקשת טוקנים]]. A ready email to 8Legs opens in your mail app: send it. Once the tokens are turned on the section shows [[Active|פעיל]]; [[Use 8Legs tokens|שימוש בטוקנים של 8Legs]] switches to them.
4. To change the default model later, pick it and press [[Save model|שמירת מודל]]. [[Replace key|החלפת מפתח]] and [[Remove|הסרה]] change or delete the key (removing it moves the organization to 8Legs tokens).`,
    },
    {
      id: 'language',
      title: 'Change the interface language',
      keywords: ['hebrew', 'english', 'עברית', 'אנגלית', 'שפה'],
      steps: `1. Open [[Settings]] and go to [[Interface|ממשק]].
2. Beside [[Language|שפה]], press [[English]] or [[עברית]]. It is saved at once, on your account, and the assistants switch too.`,
    },
    {
      id: 'theme',
      title: 'Light, dark or automatic; compact or comfortable',
      keywords: ['dark mode', 'מצב כהה', 'בהיר'],
      steps: `1. Open [[Settings]] and go to [[Interface|ממשק]].
2. Under [[Appearance|מראה]], set [[Theme|ערכת צבעים]] to [[Light|בהיר]], [[Dark|כהה]] or [[Automatic|אוטומטי]].
3. Set [[Density|צפיפות]] to [[Compact|צפוף]] or [[Comfortable|נוח]]. Both apply at once and are kept by this browser.`,
    },
    {
      id: 'accessibility',
      title: 'Larger text, high contrast and the other accessibility options',
      keywords: ['accessibility', 'a11y', 'text size', 'bigger text', 'contrast', 'screen reader', 'keyboard', 'נגישות', 'הגדלת טקסט', 'ניגודיות', 'קורא מסך', 'מקלדת'],
      steps: `1. Press [[Accessibility|נגישות]] at the foot of the sidebar (or open [[Settings]], go to [[Interface|ממשק]] and press [[Accessibility options|אפשרויות נגישות]]).
2. Pick a Text size, and switch on what helps: High contrast, Underline links, Readable font, Stop animations and videos, Clear keyboard focus, Large cursor. Each applies at once.
3. Press Escape or ✕ to close the menu. The choices stay in this browser, on every page of 8Legs; Reset all puts everything back.

The menu's [[Accessibility statement|הצהרת נגישות]] says what is accessible, what is not yet, and how to reach us.`,
    },
    {
      id: 'connect-ai',
      title: 'Connect Claude, ChatGPT or Cursor to 8Legs',
      steps: `1. Open [[Settings]] and go to [[Connect an AI|חיבור AI]].
2. Copy the [[Server address|כתובת השרת]].
3. Pick the tab of your AI: [[Claude]], [[Claude Code]], [[ChatGPT]] or [[Cursor & others|Cursor ואחרים]], and follow the steps it shows. See [Connecting an AI](#connect-ai).`,
    },
    {
      id: 'token',
      title: 'Make or revoke a personal access token (for the CLI or an MCP client)',
      steps: `1. Open [[Settings]] and go to [[Personal access tokens]].
2. Type a name you will recognise (the machine, the client) and press [[Create token|צור טוקן]].
3. Copy it now: it is never shown again.
4. To end one, press [[Revoke|בטל]] on its row. A connected AI is listed there too, marked [[Connected AI|AI מחובר]], with [[Disconnect|נתק]].`,
    },
    {
      id: 'password',
      title: 'Change your password',
      steps: `1. Open [[Settings]] and go to [[Account|חשבון]].
2. Press [[Change password|שינוי סיסמה]].
3. Fill in [[Current password|סיסמה נוכחית]], [[New password (8+ characters)|סיסמה חדשה (8 תווים לפחות)]] and [[New password again|שוב את הסיסמה החדשה]], and press [[Change password|החלפת סיסמה]].

Changing the password disconnects every AI connected to your account.`,
    },
    {
      id: 'sign-out',
      title: 'Sign out',
      steps: `1. Open [[Settings]] and go to [[Account|חשבון]].
2. Press [[Sign out|יציאה]]. (Or ⋯ at the foot of the sidebar › [[Log out|התנתקות]].)`,
    },
  ],
};
