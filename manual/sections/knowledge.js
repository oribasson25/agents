export default {
  id: 'knowledge',
  label: "Knowledge",
  title: "Knowledge (AI Agent tab)",
  tab: 'knowledge',
  where: '[[AI Agents]] › open an AI Agent › [[Knowledge]]',
  who: 'Anyone with edit access to the AI Agent',
  keywords: ['knowledge base', 'documents', 'rag', 'faq', 'pdf', 'upload', 'crawl', 'website', 'ידע', 'מסמכים', 'מאגר ידע', 'שאלות נפוצות', 'אתר', 'העלאה'],
  about: `The knowledge base is the set of documents the agent answers from. For every message it finds the passages that answer it and receives them in its prompt under \`## Knowledge\`, with rules for using them: facts only from there, and a plain “I don’t have that information” when it is not there.

Documents belong to the agent, not to its draft: a change is live right away, with no publishing.

### The Knowledge tab

- [[Documents|מסמכים]] — drop files on the page (PDF, Word, TXT, MD, CSV) or write a document there. A document opens as a page of its own: [[Read|קריאה]], [[Edit|עריכה]], and [[Pieces|קטעים]], which shows how it was split and which questions each piece answers
- [[Websites|אתרים]] — a site read whole; see below
- [[Try a question|לנסות שאלה]] — type what a customer would ask and see the pieces the agent would be handed, best first. When the right piece is missing, that is the document to write

A document can be kept under a skill, to keep a long list in order. Every document is searched on every channel either way.

### What happens to a document

Its text stays exactly as you wrote it. Beside it, the platform keeps an index of its **pieces**: cut along headings, numbered clauses, tables and question-and-answer pairs, so that a rule stays together with its conditions, a table row keeps its column names, and each piece knows its document and section.

It can be found by its words the moment it is saved. The rest is added within a minute or so, while the document says **Learning it**.

- **By words** — Hebrew prefixes and endings are understood (\`המנוי\` finds \`מנויים\`), a rare word counts for more than a common one, and words like “the” or “want” count for nothing
- **By meaning** — “I’m moving away, what will it cost me to leave?” finds the clause on exit fees, and a Hebrew question finds an English document. An organization that runs on its own Claude key does not have this one
- **By the questions it answers** — the organization’s model writes, for each piece, how people would ask for it. Crawled pages are skipped: a crawl can be hundreds of pages

### How the agent uses it

The search takes the message together with the talk before it, so “and on weekends?” still finds the opening hours. When what came back does not answer, the agent searches again in its own words, a few ways at once, with a built-in tool, \`search_knowledge\`; it sees the titles and headings of all the documents, so it knows what there is to look for. A passage arrives with the text around it, and a short document arrives whole, so the exception under a rule comes with the rule. Documents of up to about 8,000 characters in all are given to it whole, with nothing to miss.

> **Tip:** One subject to a section, under a heading that names it, with the conditions beside each rule. Keyword lines are no longer needed.

**Tidy with AI**, in a document’s ⋯ menu, has the model rewrite a messy text into short sections. It runs only when you ask, the original is kept, and the same menu puts it back.

### Crawling a site

You give one address, choose how many pages to read, and the crawler walks **the whole domain** — not just the page you gave it. Each page is stored as a document marked \`web\`, headings (\`h1\`–\`h6\`) become sections, and each page is split into passages like any other document. Its pages are read again every day at 07:00 and 13:00.

How it finds the domain: it starts from the address you gave and from wherever that redirects to, and follows every internal link on every page. In parallel it reads the site’s \`sitemap.xml\`, which is the only way to reach pages nothing else links to. \`example.com\` and \`www.example.com\` are the same site; a subdomain like \`blog.example.com\` is a different one and needs its own address.

> **Careful:** The crawler reads the HTML the server returns — it does **not** run JavaScript. A site built in the browser (React, Vue, Angular) will return nearly empty pages, and the interface reports how many of those were found. In that case pasting the content by hand works better.

- Crawled pages are **not** tidied automatically — a crawl can be hundreds of pages. You can tidy a single page by hand
- A very large page is cut at 60,000 characters
- The site’s \`robots.txt\` is respected. Pages the site blocks are not read
- The previous crawl’s documents are deleted only once there is a new page to replace them. A site that does not answer leaves the existing knowledge in place and reports the error
- It marks **more of the site remains** when the page budget or the time ran out — raise the page count and run it again

Separately, when a user sends a URL in the test chat, up to three addresses from that message are fetched immediately and handed to the model under \`## Fetched Web Pages\` — without being stored in the knowledge base.`,
  tasks: [
    {
      id: 'upload',
      title: 'Add documents (PDF, Word, TXT, MD, CSV)',
      keywords: ['upload', 'file', 'pdf', 'word', 'העלאת קובץ'],
      steps: `1. Open the AI Agent › [[Knowledge]] › [[Documents|מסמכים]].
2. Drag the files onto the page, or press [[Add documents|להוסיף מסמכים]] (on an empty tab, [[Upload files|להעלות קבצים]]) and pick them.
3. Each file is read and saved; a scanned file with no text in it has to be turned into text first.
4. It is live right away, with no publishing. It can be found by its words at once, and the rest is learned within a minute or so.`,
    },
    {
      id: 'add-text',
      title: 'Write a document by hand',
      keywords: ['faq', 'price list', 'policy', 'מחירון', 'תקנון'],
      steps: `1. Open the AI Agent › [[Knowledge]].
2. Press [[Write|לכתוב]] (on an empty tab, [[Write a document|לכתוב מסמך]]).
3. Give it a [[Title|כותרת]] and write the text: one subject to a section, under a heading that names it, with the conditions beside each rule.
4. Optionally, under [[Under|תחת]], keep it under one of the skills to keep a long list in order (it is searched on every channel either way).
5. Press [[Save|לשמור]].`,
    },
    {
      id: 'edit-doc',
      title: 'Read, change, tidy or delete a document',
      steps: `1. Open the AI Agent › [[Knowledge]] › [[Documents|מסמכים]] and press the document ([[Search the documents|לחפש במסמכים]] finds it).
2. [[Read|קריאה]] shows it; [[Pieces|קטעים]] shows how it was split and which questions each piece answers; [[Edit|עריכה]] lets you change it, then [[Save|לשמור]].
3. In its ⋯ menu: [[Tidy with AI|לסדר עם AI]] rewrites a messy text into short sections (the original is kept, and [[Restore the original text|להחזיר את הטקסט המקורי]] brings it back); [[Learn again|ללמוד מחדש]] re-indexes it; [[Delete|למחוק]] removes it at once.`,
    },
    {
      id: 'website',
      title: 'Teach an AI Agent a whole website',
      keywords: ['crawl', 'scrape', 'site', 'url', 'סריקה', 'אתר'],
      steps: `1. Open the AI Agent › [[Knowledge]] › [[Websites|אתרים]].
2. Type the site's address (https://…) under [[Read a website|לקרוא אתר]].
3. Choose [[How many pages of the site to read|כמה עמודים מהאתר לקרוא]].
4. Press [[Read the site|לקרוא את האתר]]. The counter shows how many pages were read. Its pages are read again every day at 07:00 and 13:00.
5. If it says [[The site has more pages than were read. Raise the number of pages and read it again.|באתר יש עוד עמודים שלא נקראו. אפשר להעלות את מספר העמודים ולקרוא שוב.]], raise the number and press [[Read again|לקרוא שוב]].
6. [[Remove the site|להסיר את האתר]] takes every page of it out of the knowledge.`,
    },
    {
      id: 'try',
      title: 'Check what the AI Agent would find for a question',
      keywords: ['test knowledge', 'retrieval', 'search', 'בדיקה'],
      steps: `1. Open the AI Agent › [[Knowledge]] › [[Try a question|לנסות שאלה]].
2. Type [[What would a customer ask?|מה לקוח היה שואל?]] and press [[Look|לחפש]].
3. You see the pieces the AI Agent would be handed, best first. If nothing answers it ([[Nothing in the documents answers this|אין במסמכים תשובה לזה]]), that is the document to write.`,
    },
  ],
};
