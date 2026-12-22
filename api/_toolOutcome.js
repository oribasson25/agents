/**
 * Whether a chatbot's tool did what it was asked, and what of each run a
 * conversation keeps.
 *
 * A tool answers the model in words, a failure too ("The table tool failed:
 * …"), and the model reads them the same way. The platform also needs to know
 * which runs failed: a tag can be put on a conversation because a tool failed
 * or succeeded (api/_tags.js), and the conversation analysis reads it. A tool
 * that failed hands back `failure(text)`: it reads as its text wherever it is
 * turned into a string, and `isFailure` tells it apart.
 *
 * Each answer of a stored conversation keeps the tools it ran as `tools:
 * [{ name, input, result, failed? }]` (keptTools): Interactions, tagging,
 * the analysis and get_conversation read them there.
 */

const FAILED = Symbol('tool failed');

/** A tool's answer that says it failed. `String(it)` is the text. */
export function failure(text) {
  return { [FAILED]: true, text: String(text), toString() { return this.text; } };
}

export const isFailure = (v) => !!(v && typeof v === 'object' && v[FAILED]);

/* What a table tool answers when it did not do what it was asked (api/_tables.js runAgentTableTool). */
const TABLE_FAILED = /^(No tables are enabled|No table called|Nothing was saved|Nothing was changed|Unknown table tool)|Find the row with table_find first\.$/;

/** A table tool's answer, marked when it says nothing was done. */
export const tableOutcome = (text) => (TABLE_FAILED.test(String(text)) ? failure(text) : text);

/* What the automation tools answer when nothing ran, or the run failed (api/_automationTools.js runAgentAutomationTool). */
const AUTOMATION_FAILED = /^(There are no automations|There is no automation called|The automation could not be started|The automation failed|Unknown tool)|cannot be run\.$/;

/** An automation tool's answer, marked when it says the automation did not run, or failed. */
export const automationOutcome = (text) => (AUTOMATION_FAILED.test(String(text)) ? failure(text) : text);

/* The platform's own words for a tool that failed, for a run stored before runs were marked (2026-12-22). */
const SAID_FAILED = /^(The table tool failed|The automation tool failed|Error: |Unknown tool|The send_email tool is disabled|No URL provided)/;

/** Whether a stored tool run failed: marked so, or (stored before runs were marked) said so in the platform's words. */
export function ranFailed(t) {
  if (!t) return false;
  if (t.failed) return true;
  const said = String(t.result == null ? '' : t.result);
  return SAID_FAILED.test(said) || TABLE_FAILED.test(said) || AUTOMATION_FAILED.test(said);
}

/* What Postgres refuses in jsonb, which would lose the whole conversation: a NUL, and half an emoji (a text cut in its middle). */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const clip = (v, n) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v === undefined ? null : v) || '';
  return (s.length > n ? `${s.slice(0, n)}…` : s).replace(UNSTORABLE, '');
};
/* A tool's input as it was, unless it is long: then the start of it, as text. */
const shortInput = (v, n) => {
  const s = JSON.stringify(v === undefined ? null : v) || '';
  return s.length > n ? clip(s, n) : v;
};

/** The tools an answer ran, as a stored conversation keeps them: at most `chars` of what each was given, and of what it gave back. */
export function keptTools(list, chars = 800) {
  return (Array.isArray(list) ? list : []).filter((t) => t && t.name).slice(0, 30).map((t) => ({
    name: String(t.name),
    ...(t.input !== undefined ? { input: shortInput(t.input, chars) } : {}),
    ...(t.result !== undefined ? { result: clip(t.result, chars) } : {}),
    ...(t.failed ? { failed: true } : {}),
  }));
}

/**
 * A conversation about to be stored, with the tools its earlier answers ran
 * put back from what was stored before: a channel that rebuilds the
 * conversation from what the page sent (the widget, an app, a video call)
 * sends no tools with it. An answer is matched by its words.
 */
export function withEarlierTools(messages, stored) {
  if (!Array.isArray(messages) || !Array.isArray(stored) || !stored.length) return messages;
  const byText = new Map();
  for (const m of stored) {
    if (m && m.role === 'assistant' && typeof m.content === 'string' && Array.isArray(m.tools) && m.tools.length) byText.set(m.content, m.tools);
  }
  if (!byText.size) return messages;
  return messages.map((m) => (m && m.role === 'assistant' && !m.tools && byText.has(m.content) ? { ...m, tools: byText.get(m.content) } : m));
}
