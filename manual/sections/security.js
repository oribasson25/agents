export default {
  id: 'security',
  label: "Security & privacy",
  title: "Security and privacy",
  where: 'Across the whole platform',
  keywords: ['security', 'privacy', 'secrets', 'dlp', 'data', 'permissions', 'אבטחה', 'פרטיות', 'סודות', 'מידע רגיש'],
  about: `### What is kept apart between users

- An agent belongs to an organization, and every call to the server checks what the person may do to it before it returns or changes anything
- A Gmail connection is per agent, and reachable only by that agent’s owner
- A WhatsApp number is exclusive to one agent, and routing is decided by proof of the app secret (the platform’s own, for a number connected with a Meta account) — not by whoever entered the number last. A number entered by hand is saved only once its token is shown to reach it
- A person someone added to an organization starts with a temporary password that has to be replaced at first sign-in

### What to know about secrets

- WhatsApp tokens and tools’ secrets are stored in the database. An organization’s own model key, secret global variables and MCP server keys are stored encrypted and never shown again; the platform’s own keys are never shown to any organization
- Secret values are exposed to your tool’s code at runtime — anyone who can edit the tool can read them
- The assistant is given the names of secrets only, never the values
- Passwords are stored hashed, and cannot be read back by anyone, including an administrator

### What is exposed to the public

- The widget, the video call, public apps and the WhatsApp webhook face the world; a conversation through any of them is charged to your organization
- The knowledge base is pulled into answers — do not put anything in it you are not prepared to have said to a customer
- DLP hides credit card and national ID patterns, not every piece of identifying data. It is a layer, not a guarantee

> **Tip:** Watch [[Interactions]] to see what is actually being asked and what the agent actually said. It is the best tool there is for catching both leaks and wrong answers.`,
  tasks: [
  ],
};
