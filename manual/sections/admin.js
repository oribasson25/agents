export default {
  id: 'admin',
  label: "Admin",
  title: "Admin (platform admins)",
  screen: 'admin',
  where: '[[Organization|ארגון]] › [[Admin]]',
  who: 'Platform admins only',
  keywords: ['platform admin', 'organizations', 'phone numbers', 'twilio', 'all users', 'billing', 'markup', 'ceiling', 'openrouter', 'אדמין פלטפורמה', 'ארגונים', 'כל המשתמשים', 'חיוב', 'תקרה'],
  about: `The platform admin’s screen, shown only to them: every organization on the platform, its people, its money and the models it runs on. It is in English in both languages. Its tabs:

- [[Organizations]] — every organization, with its people, tables, where its models come from and what it cost this month. A new organization is made here with its first admin (people can also sign up by themselves).
- [[Phone numbers]] — every number in the platform's own Twilio account, and the organization each is given to. Below them, the organizations that connected a Twilio account of their own, and how many numbers each added.
- [[Users]] — everyone on the platform. Pressing a person opens their AI Agents, to see and edit them; a new password and deleting are in the row’s ⋯ menu.
- [[Usage]] — what every organization used this month, the cost and what was charged.
- [[Platform]] — the default model, the monthly ceiling, the platform’s model keys, and the message an organization gets when it runs out.
- [[Conversations]] — every conversation on the platform, with full transcripts. [[Interactions]] is better for filtering; this is better for a general look.

> **Careful:** Duplicating an AI Agent to another user does not carry its Gmail connection or WhatsApp settings: tokens and numbers never move between users.`,
  tasks: [
    {
      id: 'new-org',
      title: 'Create an organization with its first admin',
      steps: `1. Open [[Admin]] › [[Organizations]] and press [[New organization|ארגון חדש]].
2. Write the [[Organization|שם הארגון]] name and [[Its admin's username|שם המשתמש של האדמין שלו]]. Optionally set a [[Monthly cap ($)|תקרה חודשית ($)]] and a [[Markup (%)|תוספת (%)]].
3. Press [[Create|יצירה]]. The admin's temporary password is shown once: give it to them. They add the rest of their people under [[Team]].`,
    },
    {
      id: 'give-number',
      title: 'Give a phone number to an organization, move it or take it back',
      steps: `1. Buy the number in the platform's Twilio account first; it then shows on [[Admin]] › [[Phone numbers]].
2. Beside the number, under [[Which organization has it|לאיזה ארגון הוא משויך]], pick the organization. It shows in that organization's [Phone numbers](#connections/phone-number) at once, and its admin picks the AI Agent that answers it (they cannot remove it).
3. To move it, pick another organization and press [[Move it|העברה]]; its agent and name start over. To take it back, pick [[Not given|לא משויך]] and press [[Take it back|החזרה]].
4. A number marked [[No longer in the Twilio account: calls to it do not reach the platform.|כבר לא בחשבון ה-Twilio: שיחות אליו לא מגיעות לפלטפורמה.]] was removed in Twilio; one that [[This number cannot take calls.|המספר הזה לא מקבל שיחות.]] cannot be given.`,
      keywords: ['phone number', 'twilio', 'give number', 'assign number', 'מספר טלפון', 'שיוך מספר'],
    },
    {
      id: 'user',
      title: 'Open, reset or delete any user',
      steps: `1. Open [[Admin]] › [[Users]]. Search in [[Search people]] or filter by organization.
2. Press a person to open their AI Agents.
3. In the row's ⋯ menu, reset their password (a temporary one is shown once) or delete them: type the username and press [[Delete forever]]. Their AI Agents and everything those own go with them.`,
    },
    {
      id: 'usage',
      title: 'See and limit what each organization costs',
      steps: `1. Open [[Admin]] › [[Usage]]: each organization's calls, tokens, cost and charge this month.
2. [[Start counting again|להתחיל לספור מחדש]] starts the month's count from now.
3. Under [[Platform]], set the [[Default model|מודל ברירת מחדל]], the [[Monthly ceiling ($)|תקרה חודשית ($)]] and the public visitors' share, and press [[Save|שמור]].`,
    },
  ],
};
