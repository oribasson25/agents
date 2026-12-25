export default {
  id: 'video',
  label: "Video call",
  title: "Video call (AI Agent tab)",
  tab: 'video',
  where: '[[AI Agents]] › open an AI Agent › [[Video call]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['video', 'camera', 'screen share', 'iframe', 'embed', 'website', 'וידאו', 'מצלמה', 'שיתוף מסך', 'שיחת וידאו', 'הטמעה'],
  about: `A page you can put on any website (in an iframe) or send as a link: visitors talk with the AI Agent out loud and show it things with their camera, or by sharing their screen on a computer. It speaks in the voice set in [Voice call](#voice), with the agent's prompt, skills, tools and knowledge.

The agent sees still pictures taken while the visitor speaks, not live video. The pictures are not kept: the conversation keeps one line about each.

Visitors get the published version, so publish after changing anything here.`,
  tasks: [
    {
      id: 'turn-on',
      title: 'Turn on video calls and put one on a website',
      steps: `1. Open the AI Agent › [[Video call]] and switch on [[Video calls|שיחות וידאו]].
2. Under [[What it sees|מה הוא רואה]], choose what [[Visitors can show|המבקרים יכולים להראות]]: [[Camera and screen|מצלמה ומסך]], [[Camera|מצלמה]] or [[Screen|מסך]].
3. In [[What people will show it|מה יראו לו]], write a line or two on what to look for (“routers and modems, mostly the lights and the model sticker”). How to handle what it sees goes in a skill.
4. Under [[Limits|מגבלות]], choose the [[Longest call|שיחה ארוכה ביותר]].
5. Leave [[Only on my websites|רק באתרים שלי]] on and write your sites, one per line (*.example.com covers every subdomain). Off, any website can show the call and every call is charged to you.
6. [Publish](#branches/publish) the AI Agent.
7. Under [[Put it on a website|הצבה באתר]], pick the [[Button colour|צבע הכפתור]] and [[Height|גובה]], press [[Copy code|העתקת הקוד]] and paste it into your page where the call should appear. Keep the allow="…" part: it lets the page use the camera and microphone.`,
    },
    {
      id: 'link',
      title: 'Send someone a link to a video call',
      steps: `1. Open the AI Agent › [[Video call]]; video calls must be on and published.
2. Under [[Put it on a website|הצבה באתר]], press [[Copy link|העתקת הקישור]] and send it. It opens in their browser.
3. [[Open the call|פתיחת השיחה]] opens it for you, to try it yourself.`,
    },
  ],
};
