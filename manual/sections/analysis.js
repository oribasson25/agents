export default {
  id: 'analysis',
  label: "Analysis",
  title: "Conversation analysis (AI Agent tab)",
  tab: 'analysis',
  where: '[[AI Agents]] › open an AI Agent › [[Analysis]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['score', 'quality', 'success goals', 'summary', 'evaluate', 'ציון', 'ניתוח', 'יעדי הצלחה', 'סיכום שיחה', 'איכות'],
  about: `An AI Agent can check each of its conversations once it ends: a model reads it, writes a summary by your instructions and judges each of your **success goals**. The conversation gets a **score from 0 to 100** and passes or not. It is set up on the agent’s [[Analysis]] tab, and it is part of the agent like everything else: it changes the draft, and works once you publish.

### When a conversation is analyzed

- **A phone call**: a minute after it hangs up.
- **WhatsApp**: when the agent ends the conversation, or half an hour after it goes quiet.
- **The website chat and apps**: half an hour after it goes quiet.
- A conversation that carries on afterwards is analyzed again once it is quiet again, and the new analysis replaces the old one.
- Switching it on starts from that moment: earlier conversations are not analyzed by themselves. **Analyze now** on a conversation’s Analysis tab does any one by hand, test chats included.

### Success goals and the score

Write each goal as a rule — what has to happen for it to be met: “The agent asked for the order number before looking the order up.” A goal is either **met or not**, or a **rating from 1 to 5** (describe what a 5 looks like). Each has a weight from 1 to 10.

- The score is worked out by the platform, not guessed by the model: a met goal earns its whole weight, a rating earns (rating − 1) / 4 of it, and the score is the share of all the weights earned.
- **Only when it comes up**: a goal about something that may not happen (“quoted the right price” when nobody asked) is left out of the score when it did not come up. Any other goal that did not happen is not met.
- A goal **fails** when it is not met, or rated 2 or less. A **critical** goal that fails fails the conversation, whatever its score.
- A conversation **passes** when its score reaches the **pass mark** (70 unless you change it) and no critical goal failed.

For each goal the analysis says why, and quotes the words in the conversation it rests on.

### Trying it before publishing

**Try it** on the Analysis tab runs the settings you are editing on one of the agent’s recent conversations and shows what comes out, without keeping it, so you can sharpen a goal until it judges the way you would.

### Where you see it

- In **Interactions**, a Score column (green when the conversation passed, red when it did not), a filter for passed, did not pass, analyzed or not analyzed, and sorting by score.
- On a conversation, the **Analysis** tab: the score, the summary and every goal.
- On the agent’s Analysis tab, the last 30 days: how many were analyzed, the average score, how many passed, and how often each goal failed.
- Through MCP: the \`analysis\` field of update_chatbot, analyze_conversation and get_analysis_report.

> **Tip:** Each analysis is one call to your organization’s default model, charged like any other and listed as “Conversation analysis” in the organization's usage, under [[Team]].`,
  tasks: [
    {
      id: 'set-up',
      title: 'Have every conversation summarized and scored',
      steps: `1. Open the AI Agent › [[Analysis]].
2. Switch on [[Analyze every conversation when it ends|לנתח כל שיחה כשהיא מסתיימת]] and tick the [[Channels|ערוצים]] it applies to.
3. Under [[Summary|סיכום]], write what the summary should say (or keep the default).
4. Under [[Success goals|יעדי הצלחה]], press [[Add a goal|הוספת יעד]] for each: a name, the rule (“The agent asked for the order number before looking the order up”), [[Met or not|מתקיים או לא]] or [[Rating 1–5|דירוג 1–5]], and its [[Weight|משקל]]. Tick [[Critical|קריטי]] or [[Only when it comes up|רק כשזה עולה]] where they fit.
5. Set the [[Pass mark|ציון מעבר]] (70 unless you change it).
6. Check it on a real conversation: see [Try the analysis](#analysis/try).
7. Publish. From then on each conversation is analyzed once it ends; earlier ones are not.`,
    },
    {
      id: 'try',
      title: 'Try the analysis on a recent conversation before publishing',
      steps: `1. Open the AI Agent › [[Analysis]] and go to [[Try it|לנסות]].
2. Pick one of its recent conversations and press [[Try|לנסות]].
3. Read the score, the summary and each goal's verdict. Nothing is kept: sharpen a goal and try again until it judges the way you would.`,
    },
    {
      id: 'by-hand',
      title: 'Analyze one conversation now (a test chat included)',
      steps: `1. Open the conversation in [[Interactions]] (or a test chat in the AI Agent's [[Manual tests]]).
2. Open its [[Analysis|ניתוח]] tab and press [[Analyze now|לנתח עכשיו]].`,
    },
    {
      id: 'report',
      title: 'See how an AI Agent did over the last 30 days',
      steps: `1. Open the AI Agent › [[Analysis]].
2. The report shows [[Analyzed|נותחו]], [[Average score|ציון ממוצע]], [[Passed|עברו]], and how often each goal failed.
3. To read the conversations behind it, filter [[Interactions]] by score or by passed / did not pass.`,
    },
  ],
};
