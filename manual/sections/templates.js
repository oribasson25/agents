export default {
  id: 'templates',
  label: "Document templates",
  title: "Document templates",
  screen: 'templates',
  where: '[[Build|בנייה]] › [[Document templates]]',
  who: 'The organization’s admin adds and changes them; everyone can use them',
  keywords: ['pdf', 'word', 'docx', 'excel', 'xlsx', 'quote', 'invoice', 'contract', 'report', 'generate document', 'תבנית', 'מסמך', 'הצעת מחיר', 'חשבונית', 'חוזה', 'דוח', 'וורד', 'אקסל'],
  about: `A template is a document with \`{{marks}}\` where the values go: a quote, a contract, an invoice, a report. An automation’s [[Create document|יצירת מסמך]] step fills it with the run’s values and gives back the finished file. They are under [[Document templates]] in the sidebar, and every automation of the organization can use them.

### Three kinds

- **PDF** — a page you design in the platform, in HTML, with a live preview. Describe it in words and the organization’s model writes it or changes it. It is printed to an A4 PDF, Hebrew included.
- **Word** — your own .docx, made in Word, with the marks typed into it. Its fonts, styles, headers, footers and tables stay exactly as they are.
- **Excel** — your own .xlsx, with the marks in its cells. Formulas, formats and merged cells stay; a cell that is only a mark becomes a number when its value is one.

### The marks

\`\`\`
{{client_name}}              a value
{{client.city}}              a value inside another
{{#items}} … {{/items}}      repeated for each item of a list
{{^items}} … {{/items}}      shown only when the list is empty (or the value is)
{{{html}}}                   a value placed as HTML, in a PDF template only
\`\`\`

Inside a repeated part, the marks are the item’s own names: \`{{name}}\`, \`{{price}}\`. In Word, a repeated part inside a table repeats its rows; in Excel, the rows from the opening mark to the closing one repeat, and formulas below them, like \`=SUM(D4:D4)\`, grow to take in the new rows.

### Trying one

[[Try it|לנסות]] fills the template with example values and downloads the result. The examples start from the marks the template has; change them as JSON to see a long list or an empty one.

### In an automation

Pick the template in a Create document step and give each mark its value, such as \`{{sql_1.rows}}\` for a list. Later steps read \`{{id.file}}\` (for an email’s attachments), and \`{{id.link}}\`, which downloads the document for 30 days. A finished document is at most 3 MB, and a template file at most 4 MB.

> **Tip:** Cron jobs make one with \`legs.document('Quote', values)\`, and an AI over MCP has \`list_document_templates\`, \`save_document_template\` and \`try_document_template\`.`,
  tasks: [
    {
      id: 'new-pdf',
      title: 'Design a PDF template (a quote, an invoice)',
      steps: `1. Open [[Document templates]] and press [[New template|תבנית חדשה]].
2. Choose [[PDF]] and press [[Design it|לעיצוב]].
3. Write its [[Name|שם]] (a step picks it by its name) and, optionally, a [[Description|תיאור]].
4. Under [[Have it written for you|שהמודל יכתוב אותה]], say what the document is and what it shows (“A price quote with our logo, the client's name, a table of items with prices, VAT and a total”) and press [[Write it|לכתוב]]. It takes up to a minute.
5. Read the preview ([[How it comes out, with the example values|איך זה יוצא, עם הערכים לדוגמה]]). To change it, write under [[Change it in words|שינוי במילים]] and press [[Change it|לשנות]], or edit [[The page (HTML)|העמוד (HTML)]] yourself.
6. Press [[Save|שמירה]].`,
    },
    {
      id: 'new-file',
      title: 'Use your own Word or Excel file as a template',
      steps: `1. In Word or Excel, type marks where the values go: {{client_name}} for a value; for rows that repeat, {{#items}} in the first cell of the row and {{/items}} in the last.
2. Open [[Document templates]] and press [[New template|תבנית חדשה]].
3. Choose [[Word]] or [[Excel]], write its [[Name|שם]] and choose [[The file|הקובץ]].
4. Press [[Add template|הוספת תבנית]]. Its marks show under [[What it asks for|מה היא צריכה]].`,
    },
    {
      id: 'try',
      title: 'Try a template with example values',
      steps: `1. Open [[Document templates]] and press [[Try it|לנסות]] on the template (or inside it).
2. To try other values, change [[Example values, to try it|ערכים לדוגמה, כדי לנסות]] (JSON, like { "client_name": "Dana", "items": [ … ] }). [[Back to the examples|חזרה לדוגמאות]] resets them.
3. The finished file downloads.`,
    },
    {
      id: 'use',
      title: 'Make a document in an automation',
      steps: `1. Open the automation and add a step: [[Create document|יצירת מסמך]] (see [Add a step](#automations/add-step)).
2. Pick the template and fill each of its marks with a value from earlier steps.
3. After it, attach {{step.file}} to a [[Send email|שליחת מייל]] step, or send {{step.link}} in a [[Send WhatsApp|שליחת וואטסאפ]] step.`,
    },
    {
      id: 'replace-delete',
      title: 'Replace a template’s file, or delete it',
      steps: `1. Open [[Document templates]] and press [[Edit|עריכה]] on the template.
2. For Word or Excel, [[Download it|הורדה]] gives you the file to change; [[Replace the file|החלפת הקובץ]] puts in the new one. Press [[Save|שמירה]].
3. To delete it, press [[Delete|מחיקה]] on its card and confirm. Automations that use it will fail at that step.`,
    },
  ],
};
