export default {
  id: 'kv',
  label: 'KV',
  title: 'KV: what an AI Agent keeps from each conversation (AI Agent tab)',
  tab: 'kv',
  where: '[[AI Agents]] › open an AI Agent › [[KV]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['key value', 'collect details', 'lead details', 'name phone email', 'save details', 'פרטים', 'איסוף פרטים', 'מפתחות'],
  about: `Every conversation has its own KV: keys and values kept with it, on every channel (website, WhatsApp, phone and voice calls, the test chat). You see them in [[Interactions]] and [[Manual tests]], and over MCP.

- [[Personal details|פרטים אישיים]] — when on, the AI Agent saves what people tell it by itself: name, phone, email, business, what they want, an order number.
- [[Your own keys|מפתחות משלך]] — keys you define (letters, digits and _, in English, like \`budget\`), each with a description of what to keep and when. The AI Agent saves each as soon as it learns it.
- [[From a Python tool|מטול בפייתון]] — in every tool, \`kv\` is this conversation's KV, a dict: read and write it inside \`run()\`. Values are text, numbers or True/False; None takes a key off.
- [[Saved lately|נשמר לאחרונה]] — what recent conversations kept, by channel.`,
  tasks: [
    {
      id: 'collect',
      title: 'Have an AI Agent keep details from every conversation',
      steps: `1. Open the AI Agent › [[KV]].
2. Switch on [[Personal details|פרטים אישיים]] for name, phone, email and the like.
3. For anything else, press [[Add a key|הוספת מפתח]], give it a name in English (\`budget\`) and a description of what to keep and when (“The budget the customer mentions, as a number”).
4. Publish. What each conversation kept shows on it in [[Interactions]], and under [[Saved lately|נשמר לאחרונה]] here.`,
    },
  ],
};
