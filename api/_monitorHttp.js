/**
 * What the tags, issues and dashboards endpoints share: how a thrown error is
 * answered, and how a change says where it came from.
 */
import { logError } from './_errorLog.js';

/** The status and message for an error thrown by _tags.js, _issues.js or _dashboards.js. */
export function replyError(res, err, area) {
  if (err && err.status && err.status < 500) return res.status(err.status).json({ error: err.message, code: err.code });
  /* Anything else is not one of ours (a database error, a bug): its words
     go to the log, and the caller gets a plain answer. */
  console.error(`[${area}]`, err);
  logError({ source: area, message: (err && (err.stack || err.message)) || String(err) });
  return res.status(err && err.status ? err.status : 500).json({ error: err && err.status ? err.message : 'Something went wrong. Try again.' });
}

/** 'mcp' for a call an outside assistant (or a personal agent) made, 'cli' for a token, else 'user'. */
export const viaOf = (user) => (user && user.via === 'mcp' ? 'mcp' : user && user.viaToken ? 'cli' : 'user');
