export default {
  id: 'start',
  label: 'Getting around',
  title: 'Getting around',
  screen: 'docs',
  where: 'Everywhere: the sidebar on the left, the bar across the top. This guide is [[Documentation]], at the foot of the sidebar',
  keywords: ['sign up', 'register', 'login', 'account', 'sidebar', 'menu', 'navigation', 'הרשמה', 'כניסה', 'התחברות', 'חשבון', 'תפריט', 'ניווט', 'סיסמה'],
  about: `8Legs.ai is where an organization builds its AI Agents (the chatbots that talk to its customers on a website, WhatsApp, the phone and video calls) together with what they work with: tables, automations, apps, document templates and connections. Each AI Agent is one definition: a base prompt, skills, Python tools, knowledge, the tables and automations it may use, and its channels.

The app is built for a computer. A phone that opens it gets a page that explains 8Legs instead, and there is no way into the app from there.

### The sidebar

From the top:
- [[Home]] — a conversation with the platform assistant, where an AI Agent, an automation, an app or a table gets built by asking. The corner card on it opens [[8Legs Studio]].
- [[Personal agents]] — your own team of agents, which only you reach.
- [[Build|בנייה]]: [[AI Agents]], [[Automations]], [[Document templates]], [[Cron jobs]] (organization admins only), [[Apps]], [[Tables]], [[Global variables]] and [[MCP]].
- [[Channels|ערוצים]]: [[WhatsApp agent]] (organization admins only), [[Connections]] and [[Call campaigns]].
- [[Monitor|בקרה]]: [[Interactions]] (every conversation people had), [[Dashboards]], [[Issues]] and [[Tags]].
- [[Organization|ארגון]]: [[Team]] for the organization's admin (on a personal account it is [[Usage & limits]]), and [[Admin]] for the platform's own admin.
- [[Recent chats|שיחות אחרונות]] — the conversations you had on Home.
- At the foot: [[Documentation]] (this guide), [[Settings]], and your account: which model everything runs on, and the ⋯ menu with [[Log out|התנתקות]].

The sidebar's items read the same in both interface languages; their group headings are translated. A small dot beside an item means something changed there since you last looked.

### The bar across the top

It says where you are, and every part of it but the last is a way back: inside an automation, [[Automations]] returns to the list. In its middle, [[Search, or ask the assistant…|חיפוש, או שאלה לאסיסטנט…]] (or ⌘K on a Mac, Ctrl K elsewhere) jumps to any AI Agent, automation, app, table or screen, or hands what you typed to the assistant. [[Assistant|אסיסטנט]] at its right opens the platform assistant beside any screen except Home, which is already a chat.

### Accounts

Anyone can open an account from the sign-in page. A **personal account** is one person with everything in the platform; it can be turned into an organization later. An **organization** has an admin (whoever opened it) who adds its people under [[Team]] and decides what each may see and change. Someone joining an existing organization does not sign up: its admin creates their user and gives them a temporary password.

### The interface language and the theme

The interface is in English or Hebrew, chosen on the account, so it follows you to any browser. This guide is written in English either way, with the Hebrew interface's words beside the English. Light, dark or automatic is chosen per browser. Both are under [[Settings]].`,
  tasks: [
    {
      id: 'sign-up',
      title: 'Open an account',
      keywords: ['register', 'new account', 'הרשמה', 'פתיחת חשבון'],
      steps: `1. On the sign-in page, under [[New here?|חדשים כאן?]], press [[Start building|מתחילים לבנות]].
2. Pick who it is for: [[Personal account|חשבון אישי]] (just you) or [[Organization|ארגון]] (you and your team, with you as its admin).
3. For an organization, fill in [[Organization name|שם הארגון]].
4. Fill in [[Username|שם משתמש]], [[Password (8 characters or more)|סיסמה (8 תווים לפחות)]] and [[Phone number|מספר טלפון]].
5. Press [[Create account|יצירת חשבון]] (or [[Create organization|יצירת ארגון]]). You are signed in at once.
6. The first screen asks for the interface language: English or עברית. Then an organization's admin lands on [[Settings]], where the models are chosen: see [Choose where the models come from](#settings/models).

Joining an organization that already exists? Do not sign up: ask its admin to add you under [[Team]].`,
    },
    {
      id: 'sign-in',
      title: 'Sign in, and the first sign-in with a temporary password',
      keywords: ['login', 'log in', 'temporary password', 'כניסה', 'התחברות', 'סיסמה זמנית'],
      steps: `1. On the sign-in page fill in [[Username|שם משתמש]] and [[Password|סיסמה]], and press [[Sign in|כניסה]].
2. If an admin made your user, the first sign-in asks you to [[Choose your password|בחירת סיסמה]] before anything else. Pick one of 8 characters or more.
3. Signing in lasts while the browser is open: closing it signs you out.

Forgot your password? Only an admin can reset it: an organization's admin does it under [[Team]] and gives you a new temporary password.`,
    },
    {
      id: 'navigate',
      title: 'Find a screen',
      keywords: ['where is', 'menu', 'איפה', 'מסך'],
      steps: `1. Every screen is an item of the sidebar on the left, under its group: [[Build|בנייה]], [[Channels|ערוצים]], [[Monitor|בקרה]], [[Organization|ארגון]].
2. Or press ⌘K (Ctrl K on Windows), type part of its name and press Enter.
3. To go back, press any earlier part of the trail in the bar across the top.
4. Pressing the sidebar item of the screen you are on takes you back to its list.`,
    },
    {
      id: 'search',
      title: 'Jump straight to an AI Agent, automation, app or table',
      keywords: ['search', 'find', 'command', 'חיפוש', 'למצוא'],
      steps: `1. Press [[Search, or ask the assistant…|חיפוש, או שאלה לאסיסטנט…]] in the bar across the top, or ⌘K / Ctrl K anywhere.
2. Type part of a name. The list shows [[Pages|עמודים]], AI Agents, automations, apps and tables that match.
3. Move with ↑↓ and press Enter to open one, or Esc to close.
4. [[New AI Agent|AI Agent חדש]] under [[Actions|פעולות]] starts a new AI Agent from here.
5. Nothing fits? The last line, “Ask the assistant: …” (“לשאול את האסיסטנט: …”), hands what you typed to the assistant.`,
    },
    {
      id: 'ask-assistant',
      title: 'Ask the assistant while looking at a screen',
      keywords: ['help', 'assistant', 'עזרה', 'אסיסטנט'],
      steps: `1. On any screen but Home, press [[Assistant|אסיסטנט]] at the right of the bar across the top.
2. A chat opens beside the page. Ask for an answer or a change: it works in your account with your access, and asks before it changes anything.
3. Press [[Assistant|אסיסטנט]] again to fold it away. Its conversations are kept: see [The platform assistant](#assistant).`,
    },
    {
      id: 'log-out',
      title: 'Log out',
      keywords: ['sign out', 'logout', 'התנתקות', 'יציאה'],
      steps: `1. At the foot of the sidebar, press ⋯ beside your account.
2. Press [[Log out|התנתקות]].`,
    },
    {
      id: 'language-and-theme',
      title: 'Switch the interface to Hebrew or English, or to dark mode',
      keywords: ['hebrew', 'english', 'dark mode', 'theme', 'עברית', 'אנגלית', 'שפה', 'מצב כהה'],
      steps: `1. Press [[Settings]] at the foot of the sidebar.
2. The language: see [Change the interface language](#settings/language). It is kept on your account.
3. The theme: see [Light, dark or automatic](#settings/theme). It is kept by this browser.`,
    },
  ],
};
