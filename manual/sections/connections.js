export default {
  id: 'connections',
  label: "Connections",
  title: "Connections",
  screen: 'connections',
  where: '[[Channels|ערוצים]] › [[Connections]]',
  who: 'The organization’s admin adds and changes them; automations of everyone it is shared with use them',
  keywords: ['gmail', 'outlook', 'microsoft 365', 'mailbox', 'email account', 'database', 'postgres', 'mysql', 'sql server', 'phone number', 'twilio', 'connect account', 'חיבור', 'חיבורים', 'ג׳ימייל', 'תיבת מייל', 'מסד נתונים', 'מספר טלפון', 'טוויליו'],
  about: `A connection is an account your automations act through: a Gmail mailbox, a Microsoft 365 mailbox, a linked WhatsApp number. The organization’s admin connects it once on the [[Connections]] screen and names it; steps then pick it by name. The sign-in behind it is stored encrypted and never shown, copied into a file or written to a run.

### WhatsApp number

Any number linked under [[WhatsApp agent]] (by scanning a QR code) can be connected. Automations can then send from it, ask for approvals on it, and start on messages it receives. Its agent and Jarvis keep working. Sending is paced — one message at a time, at most 120 an hour per number — because a linked number that sends in bulk is how a number gets banned.

### Gmail

The Gmail sign-in asks Google for permission to send mail and to read the mailbox. While the Google Cloud project is in “Testing”, only addresses on its test-user list can connect and the permission expires after 7 days — the connection then shows [[Connect again|חבר מחדש]].

### Microsoft 365 — one-time setup

Microsoft needs the platform registered as an app, once, by whoever runs this installation:

- In the **Microsoft Entra admin center** → *App registrations* → **New registration**.
- Supported account types: **Accounts in any organizational directory and personal Microsoft accounts** (multi-tenant).
- Redirect URI: platform **Web**, \`{origin}/api/connections/callback\`.
- *API permissions* → Microsoft Graph → **Delegated**: \`Mail.Send\`, \`Mail.Read\`, \`User.Read\`, \`offline_access\`.
- *Certificates & secrets* → **New client secret**; copy its **Value**.
- On the server (Vercel → Environment Variables) set \`MICROSOFT_CLIENT_ID\` to the Application (client) ID and \`MICROSOFT_CLIENT_SECRET\` to that value, then redeploy.

After that, the Microsoft 365 sign-in works for any mailbox whose organization allows users to consent to apps; where it does not, that organization’s own admin approves the app once.`,
  tasks: [
    {
      id: 'mailbox',
      title: 'Connect a Gmail or Microsoft 365 mailbox',
      who: 'The organization’s admin',
      steps: `1. Open [[Connections]]. Under [[Add a connection|הוספת חיבור]], press [[Gmail]] or [[Microsoft 365]].
2. Optionally write a [[Name|שם]] the automations will call it ("Sales inbox"); empty uses the account itself.
3. Press the sign-in button and allow the access on Google's or Microsoft's page.
4. It shows [[Connected.|החיבור נוצר.]] Automations can now send mail from it, search it, and start when mail arrives.`,
    },
    {
      id: 'whatsapp',
      title: 'Let automations use a linked WhatsApp number',
      who: 'The organization’s admin',
      steps: `1. Link the number first, on the [WhatsApp agent](#jarvis/link) screen.
2. Open [[Connections]] and press [[WhatsApp number|מספר וואטסאפ]] under [[Add a connection|הוספת חיבור]].
3. Under [[Which number|איזה מספר]], pick it, optionally name it, and press [[Connect this number|חבר את המספר]]. Automations can now send from it, ask for approvals on it and start on its messages.`,
    },
    {
      id: 'database',
      title: 'Connect your own database for SQL steps',
      who: 'The organization’s admin',
      steps: `1. Open [[Connections]] and press [[Database|מסד נתונים]] under [[Add a connection|הוספת חיבור]].
2. Choose [[Fill in the details|מילוי הפרטים]] (the [[Kind|סוג]], [[Host|כתובת השרת]], [[Port|פורט]], [[Database|מסד נתונים]], [[User|משתמש]], [[Password|סיסמה]] and [[Encryption|הצפנה]]) or [[Paste a connection string|הדבקת connection string]].
3. Press [[Save and check|שמירה ובדיקה]]. It says [[Connected: the database answered.|מחובר: מסד הנתונים ענה.]], or why signing in failed.
4. Use a database user with only the access your automations need. [[Check|בדיקה]] signs in again later to see it still answers.`,
    },
    {
      id: 'phone-number',
      title: 'Get a phone number and choose the AI Agent that answers it',
      who: 'The organization’s admin',
      steps: `1. A number comes from one of two places. 8Legs can give you one: ask the platform's admin, and it shows under [[Phone numbers|מספרי טלפון]] on [[Connections]] at once, marked [[From 8Legs|מ-8Legs]]. Or add one from your own Twilio account (see [Connect your own Twilio account](#connections/twilio)), marked [[Your Twilio|ה-Twilio שלכם]].
2. For your own Twilio: open [[Connections]] and, beside [[Your Twilio account|חשבון ה-Twilio שלכם]], press [[Add a number from it|הוספת מספר ממנו]].
3. Pick the [[Number|מספר]] from the numbers in your Twilio account (one marked “(no calls)” cannot take calls) and, optionally, give it a [[Name|שם]] for you ("Haifa line"). Press [[Add the number|הוסף את המספר]]. Its calls come to 8Legs from that moment.
4. Beside the number, under [[Which agent answers|איזה סוכן עונה]], pick the AI Agent. Until you do, callers get a busy tone.
5. Calls are answered in the voice and with the settings of that agent's [Voice call](#voice) tab, and kept in [[Interactions]]. The same number can also call people, from a [call campaign](#campaigns) or an automation.`,
      keywords: ['twilio', 'phone number', 'add number', 'busy tone', 'מספר טלפון', 'הוספת מספר', 'טוויליו'],
    },
    {
      id: 'twilio',
      title: 'Connect your own Twilio account',
      who: 'The organization’s admin',
      steps: `1. Open [[Connections]] and, under [[Phone numbers|מספרי טלפון]], press [[Connect your Twilio account|חיבור חשבון Twilio]].
2. Copy the [[Account SID]] and the [[Auth Token]] from your Twilio account's home page, under Account Info, and paste them.
3. Press [[Connect|חיבור]]. It checks them with Twilio first. The token is kept encrypted and is never shown again.
4. Add its numbers: see [Get a phone number](#connections/phone-number). Twilio bills you directly for those numbers and their calls; calls, recordings, transfers and campaigns on them run through your account.`,
      keywords: ['twilio', 'account sid', 'auth token', 'own numbers', 'טוויליו', 'חשבון טוויליו'],
    },
    {
      id: 'remove-number',
      title: 'Remove a number, or disconnect your Twilio account',
      who: 'The organization’s admin',
      steps: `1. Open [[Connections]] › [[Phone numbers|מספרי טלפון]].
2. To stop using a number from your own Twilio account, press [[Remove|הסר]] beside it and confirm. A number from 8Legs has no [[Remove|הסר]]: only the platform's admin takes it back.
3. To disconnect the whole account, press [[Disconnect|ניתוק]] beside [[Your Twilio account|חשבון ה-Twilio שלכם]] and confirm. The token kept here is deleted and its numbers leave with it; numbers from 8Legs stay. You can connect it again any time.`,
    },
    {
      id: 'watch-call',
      title: 'Listen to a phone call while it happens',
      steps: `1. Open [[Connections]] › [[Phone numbers|מספרי טלפון]]. A number on a call shows [[On a call with|בשיחה עם]].
2. Press [[Watch live|צפייה בשידור חי]] to follow what is said, as it is said.
3. Calls that ended are under [[Recent calls|שיחות אחרונות]], and in [[Interactions]] with their recording.`,
    },
    {
      id: 'share-rename-remove',
      title: 'Share, rename, reconnect or remove a connection',
      who: 'The organization’s admin',
      steps: `1. Open [[Connections]] and find it.
2. Switch on [[Shared with the organization|משותף לכל הארגון]] so everyone's automations may use it (off, only whoever added it and the admins).
3. [[Rename|שנה שם]] changes its name (steps that use it refer to it by name, so update them). [[Connect again|חבר מחדש]] signs in again when access ran out.
4. [[Remove|הסר]] and confirm: automation steps that use it fail until they are pointed at another connection.`,
    },
  ],
};
