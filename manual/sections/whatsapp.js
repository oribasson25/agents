export default {
  id: 'whatsapp',
  label: "WhatsApp",
  title: "WhatsApp (AI Agent tab)",
  tab: 'whatsapp',
  where: '[[AI Agents]] › open an AI Agent › [[WhatsApp]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['whatsapp', 'meta', 'facebook', 'business number', 'cloud api', 'webhook', 'וואטסאפ', 'ווטסאפ', 'מטא', 'פייסבוק', 'מספר עסקי'],
  about: `An AI Agent’s **WhatsApp** tab connects a business number through Meta’s WhatsApp Cloud API. Customers write to the number and the agent answers; the conversations appear in [Interactions](#interactions). The number belongs to the published agent: connecting it, pausing it or disconnecting it takes effect at once, a draft cannot change it, and publishing a draft keeps it. A number belongs to one agent, platform-wide.

This is the official route. The other one, the [WhatsApp agent](#jarvis), links a number the way WhatsApp on a computer does, by scanning a QR code.

### With your Meta account

[[Continue with Facebook|המשך עם פייסבוק]] opens Meta’s own window (Embedded Signup). Sign in, choose or create the business, its WhatsApp Business account and the number, and confirm the number by SMS or a call. The platform then exchanges Meta’s one-time code for the business’s token, checks the number is in the account chosen, puts its own Meta app on the account’s messages and registers the number for the API. Nothing to copy.

> **Careful:** A number on the Cloud API cannot be used in the WhatsApp app on a phone at the same time. Use a number that is not on WhatsApp, or delete its WhatsApp account first. If the number already has a two-step verification PIN, turn it off in WhatsApp Manager before connecting.

### With details from Meta

For a business that already has a Meta app with WhatsApp:

- **Phone number ID** — WhatsApp › API Setup. The long ID, not the phone number.
- **Access token** — a permanent one, made for a system user in Meta Business settings with \`whatsapp_business_messaging\` and \`whatsapp_business_management\`. The 24-hour test token stops working the next day.
- **App secret** — App settings › Basic.

The token has to reach the number, or nothing is saved. Then the tab shows a **Callback URL** and a **Verify token**: paste both under WhatsApp › Configuration › Webhook in the Meta app, press Verify and save, and subscribe to the \`messages\` field.

### Continue with Facebook — one-time setup

The button needs the platform registered with Meta, once, by whoever runs this installation:

- In **developers.facebook.com**, create an app of type *Business* and add the **WhatsApp** product and **Facebook Login for Business**.
- Facebook Login for Business → *Configurations* → **Create configuration**, login variation *WhatsApp Embedded Signup*, with \`whatsapp_business_management\` and \`whatsapp_business_messaging\`. Copy its **Configuration ID**.
- Facebook Login for Business → *Settings*: add this site’s domain to *Allowed domains for the JavaScript SDK*, and turn on *Login with the JavaScript SDK*.
- WhatsApp → *Configuration* → Webhook: Callback URL \`{origin}/api/whatsapp/webhook\`, a verify token of your choosing; Verify and save, then subscribe to \`messages\`.
- On the server (Vercel → Environment Variables) set \`META_APP_ID\` (App ID), \`META_APP_SECRET\` (App secret), \`META_WA_CONFIG_ID\` (the Configuration ID) and \`META_WA_VERIFY_TOKEN\` (that verify token), then redeploy.

Until the app is Live, with the business verified and advanced access to the two permissions (Meta’s Tech Provider steps), only people who have a role on the app can connect a number with it.`,
  tasks: [
    {
      id: 'connect-facebook',
      title: 'Connect a WhatsApp number with your Meta account',
      steps: `1. Open the AI Agent › [[WhatsApp]].
2. Under [[With your Meta account|עם חשבון המטא שלכם]], press [[Continue with Facebook|המשך עם פייסבוק]].
3. In Meta's window, sign in, choose or create the business, its WhatsApp Business account and the number, and confirm the number by SMS or a call.
4. When the window closes, the tab shows [[Connected with a Meta account|מחובר דרך חשבון מטא]]. It answers at once: there is nothing to publish.

> **Careful:** The number cannot be in use in the WhatsApp app on a phone at the same time. If it has a two-step verification PIN, turn it off in WhatsApp Manager first.`,
    },
    {
      id: 'connect-details',
      title: 'Connect a WhatsApp number with details from your Meta app',
      steps: `1. Open the AI Agent › [[WhatsApp]].
2. Under [[With details from Meta|עם פרטים ממטא]], press [[Enter the details|הזנת הפרטים]].
3. Fill in [[Phone number ID]] (WhatsApp › API Setup in developers.facebook.com), a permanent [[Access token]] (made for a system user in Meta Business settings) and the [[App secret]] (App settings › Basic).
4. Press [[Check and connect|בדיקה וחיבור]]. Nothing is saved unless the token reaches the number.
5. Under [[The webhook, in your Meta app|ה-Webhook, באפליקציה שלכם במטא]], press [[Copy|העתקה]] next to the [[Callback URL]] and the [[Verify token]], paste both under WhatsApp › Configuration › Webhook in your Meta app, press Verify and save, and subscribe to the messages field.
6. Press [[Check the connection|בדיקת החיבור]]: it should say [[Meta answers for this number. It is ready.|מטא עונה עבור המספר. הוא מוכן.]]`,
    },
    {
      id: 'pause',
      title: 'Pause the agent on WhatsApp, or disconnect the number',
      steps: `1. Open the AI Agent › [[WhatsApp]].
2. Switch off [[Answers on WhatsApp|עונה בוואטסאפ]] to pause it; switch it on again to resume. It takes effect at once.
3. To let the number go, press [[Disconnect|ניתוק]]. [[Change the details|עדכון הפרטים]] puts in a new token or secret instead.`,
    },
  ],
};
