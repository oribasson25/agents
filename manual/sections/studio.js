export default {
  id: 'studio',
  label: '8Legs Studio',
  title: '8Legs Studio — presentations, videos and pictures',
  screen: 'studio',
  where: 'The [[8Legs Studio]] card in the corner of [[Home]], or ⌘K › [[8Legs Studio]]',
  who: "The organization's admin and members who can create things",
  keywords: ['presentation', 'deck', 'slides', 'video', 'picture', 'image', 'brand', 'design', 'מצגת', 'סרטון', 'תמונה', 'עיצוב', 'מיתוג', 'סטודיו'],
  about: `Studio makes presentations, videos and pictures from a few words, on models picked for the job, in the organization's look. It can read the AI Agents, automations, apps and tables a creation is about (a monthly report on what your agents did, with the real numbers), and nothing is made or paid for until you have seen the plan and what it costs.

Its tabs: [[Create|יצירה]] (make something), [[Creations|יצירות]] (everything made so far), [[Brand kits|שפה עיצובית]] (colours, fonts, logos, look and voice) and [[Design skills|סקילים לעיצוב]] (written instructions for a style, such as a monthly-report format).

### What happens when you make something

1. You write what you want and press [[Plan it|תכנן]].
2. Studio shows the plan: your prompt improved (what it added is marked), the outline of a deck, the shots of a video, or the words in a picture; the model, the brand kit, the design skill, what it read from the platform, and what it will cost.
3. You change anything in the plan and press [[Make the presentation|צור את המצגת]] (or the video, or the pictures). Making it carries on if you leave.

After that a presentation is edited slide by slide, by hand or by asking; a picture is changed by asking, and every change is a new version; a video gets new takes, and every take is kept.

Usage is charged to the organization like the rest of the platform.`,
  tasks: [
    {
      id: 'make',
      title: 'Make a presentation, a video or a picture',
      steps: `1. Open [[8Legs Studio]] (the card on [[Home]]) and stay on [[Create|יצירה]].
2. Pick what to make: [[Presentation|מצגת]], [[Video|סרטון]] or [[Picture|תמונה]].
3. Write what you want in the box, in your own words.
4. Optional, under the box: [[About|על]] adds an AI Agent, automation, app or table for Studio to read; [[Style|סגנון]] picks the brand kit and the design skill; [[Settings|הגדרות]] sets the number of pictures, the length or the number of slides; the panel beside it lets you pick the model yourself instead of [[Let Studio choose|ש-Studio יבחר]].
5. Leave [[Improve my prompt|שפר את הפרומט שלי]] on for Studio to add what a good result needs.
6. Press [[Plan it|תכנן]] (or ⌘Enter).
7. Check the plan and change what you want. [[Use my own words|השתמש במילים שלי]] drops Studio's rewrite; [[Plan again|תכנן מחדש]] starts the plan over.
8. Press [[Make the presentation|צור את המצגת]], [[Make the video|צור את הסרטון]] or [[Make the pictures|צור את התמונות]]. The cost and the time it takes are shown beside it.`,
    },
    {
      id: 'edit-deck',
      title: 'Change a presentation',
      steps: `1. Open it from [[Creations|יצירות]].
2. To change it by asking: type in the bar at the bottom. With a slide picked it says [[Slide|שקף]] and changes that slide; switch it to [[Whole deck|כל המצגת]] for the whole presentation (“shorter”, “add a slide on pricing”).
3. To change it by hand: double-click a text on the slide to type; drag a box to move it, its corner to resize. The panel beside the slide sets [[Size|גודל]], [[Colour|צבע]], [[Layout|פריסה]], [[Picture|תמונה]] and [[Speaker notes|הערות לדובר]].
4. In the slide list: [[Move up|למעלה]], [[Move down|למטה]], [[Duplicate|שכפול]], [[Delete the slide|מחיקת השקף]].
5. [[Undo|ביטול]] and [[Redo|חזרה]] are at the top. It saves by itself.`,
    },
    {
      id: 'export-deck',
      title: 'Present or download a presentation (PowerPoint or PDF)',
      steps: `1. Open the presentation.
2. Press [[Present|הצגה]] to show it full screen.
3. Press [[Export|ייצוא]], then [[PowerPoint (.pptx)]] or [[PDF]]. For a PDF, allow pop-ups for the site if the browser asks.`,
    },
    {
      id: 'change-picture',
      title: 'Change a picture, or make more like it',
      steps: `1. Open it from [[Creations|יצירות]].
2. Type what to change (“warmer light”, “the headline bigger”) and send. Each change is a new version, listed under [[Versions|גרסאות]]; [[Go back to this one|חזרה לזו]] returns to an earlier one.
3. Or press one of: [[Four more like it|עוד ארבע כאלה]], [[Sharper and larger|חדה וגדולה יותר]], [[Remove the background|הסרת הרקע]], [[In another shape|בצורה אחרת]].
4. [[Download|הורדה]] saves it.`,
    },
    {
      id: 'video-take',
      title: 'Change a video: make another take',
      steps: `1. Open it from [[Creations|יצירות]]. A take usually takes 2–5 minutes; you can leave and come back.
2. Type what to change and send: the model makes a new take. The cost is shown in the field.
3. Or press [[Make another take|טייק נוסף]] for the same video again. Every take is kept under [[Takes|טייקים]].
4. [[Download|הורדה]] saves the take on screen.`,
    },
    {
      id: 'creations',
      title: 'Find, duplicate or delete something made',
      steps: `1. Open [[Creations|יצירות]] in Studio, and filter by kind if you like.
2. Press one to open it.
3. On its card, [[More|עוד]] offers [[Duplicate|שכפול]] and [[Delete|מחיקה]]. Deleting takes its files with it.`,
    },
    {
      id: 'brand-kit',
      title: 'Make a brand kit (colours, fonts, logo, look)',
      keywords: ['brand', 'logo', 'colors', 'מיתוג', 'לוגו', 'צבעים'],
      steps: `1. In Studio, open [[Brand kits|שפה עיצובית]] and press [[New brand kit|שפה עיצובית חדשה]].
2. Start from [[Your website|האתר שלכם]] (colours, fonts and logo read from it), [[A brand book|ספר מותג]] (a PDF), [[Your logo|הלוגו שלכם]], [[A few words|כמה מילים]], or [[Start empty|להתחיל ריק]]. Press [[Continue|המשך]].
3. Check and change [[Colours|צבעים]], [[Fonts|פונטים]], [[Logos|לוגואים]] ([[Upload|העלאה]] adds one), [[The look|המראה]] and [[The voice|הטון]]. Warnings about contrast or fonts without Hebrew letters show as you go.
4. Press [[Save|שמירה]]. [[Make it the default|קבע כראשית]] makes Studio use it unless told otherwise.`,
    },
    {
      id: 'design-skill',
      title: 'Add a design skill (a style Studio follows)',
      steps: `1. In Studio, open [[Design skills|סקילים לעיצוב]].
2. [[Import|ייבוא]] brings a skill made for Claude or ChatGPT (a .zip or its files). [[Write one|כתיבה]] starts an empty one. [[Describe it|תארו]] lets you describe the style in words, then [[Write it|כתוב]] and Studio writes it.
3. Fill in [[Skill name|שם הסקיל]], [[When to use it|מתי להשתמש בו]] (Studio reads it to decide when the skill fits) and the [[Instructions|הוראות]].
4. [[Try it|נסו]] makes something with it; [[Save|שמירה]] keeps it; [[Export (.zip)|ייצוא (.zip)]] downloads it.
5. A brand kit can be turned into a skill too: [[Save as a design skill|שמירה כסקיל עיצוב]] on the kit.`,
    },
  ],
};
