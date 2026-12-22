import { checkAuthOrToken } from './_auth.js';
import { approvalByToken, approvalView, answerApproval, listApprovals, answerInApp } from './_approvals.js';

/*
 * Approvals that automation runs wait for.
 *
 *   GET  /approve/<token>              the page a link opens (no login: the token is the key)
 *   POST /api/approvals { token, … }   its answer
 *   GET  /api/approvals                the ones waiting in the app for the signed-in person
 *   POST /api/approvals { runId, … }   an answer given in the app
 *
 * An answer is { answer: 'yes' | 'no', fields: { key: value }, note }.
 * A link only shows a page: email scanners open links, so nothing is
 * decided until the person presses a button on it.
 */
export default async function handler(req, res) {
  const token = typeof req.query.t === 'string' ? req.query.t : (req.body && typeof req.body.token === 'string' ? req.body.token : '');
  const baseUrl = req.headers.host ? `https://${req.headers.host}` : null;
  try {
    if (token) {
      const run = await approvalByToken(token);
      if (req.method === 'GET') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Robots-Tag', 'noindex');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        return res.status(run ? 200 : 404).send(page(run ? approvalView(run) : null, token, req.query.a));
      }
      if (req.method === 'POST') {
        if (!run) return res.status(404).json({ error: 'This link is not good any more.' });
        const b = req.body || {};
        const done = await answerApproval(run, { answer: b.answer, fields: b.fields, note: b.note,
                                                 by: run.wait.email || run.wait.phone || 'link', baseUrl });
        if (!done.ok) return res.status(409).json({ error: done.why === 'already' ? 'It was answered already.' : 'Answer yes or no.' });
        return res.json({ ok: true });
      }
      return res.status(405).end();
    }

    const user = await checkAuthOrToken(req, res);
    if (!user) return;
    if (req.method === 'GET') return res.json({ approvals: await listApprovals(user) });
    if (req.method === 'POST') {
      const b = req.body || {};
      const done = await answerInApp(user, { runId: b.runId, answer: b.answer, fields: b.fields, note: b.note, baseUrl });
      if (done.ok) return res.json({ ok: true });
      const why = { already: [409, 'It was answered already.'], answer: [400, 'Answer yes or no.'], denied: [403, 'You may not answer this one.'],
                    missing: [404, 'There is no such approval.'], login: [401, 'unauthorized'] }[done.why] || [400, 'Could not answer.'];
      return res.status(why[0]).json({ error: why[1] });
    }
    return res.status(405).end();
  } catch (err) {
    console.error('[approvals]', err.message);
    return res.status(500).json({ error: 'Something went wrong.' });
  }
}

/* JSON for inside a <script>: nothing in it can close the tag. */
const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/** The page a link opens: the question, the values to change, two buttons. */
export function page(view, token, preset) {
  const he = view ? /[֐-׿]/.test(`${view.question} ${view.title}`) : true;
  const W = he
    ? { title: 'אישור', approve: 'לאשר', reject: 'לדחות', note: 'הערה (לא חובה)', change: 'אפשר לשנות לפני שמאשרים',
        gone: 'הקישור הזה כבר לא בתוקף.', answered: 'כבר ענו על זה', yes: 'אושר. תודה.', no: 'נדחה. תודה.', failed: 'זה לא עבר. נסו שוב.',
        test: 'בדיקה', ends: 'מחכה לתשובה עד' }
    : { title: 'Approval', approve: 'Approve', reject: 'Reject', note: 'A note (optional)', change: 'You may change these before approving',
        gone: 'This link is not good any more.', answered: 'This was answered already', yes: 'Approved. Thank you.', no: 'Rejected. Thank you.', failed: 'That did not go through. Try again.',
        test: 'Test', ends: 'Waits for an answer until' };
  const dir = he ? 'rtl' : 'ltr';
  const head = `<!DOCTYPE html><html lang="${he ? 'he' : 'en'}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(view && view.title ? view.title : W.title)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f6f4;color:#111;font:15px/1.6 system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:620px;margin:0 auto;padding:28px 18px 60px}.card{background:#fff;border:1px solid #e6e6e2;border-radius:14px;padding:22px}
.eyebrow{font-size:12px;font-weight:700;letter-spacing:.04em;color:#777;text-transform:uppercase;margin:0 0 6px}
h1{font-size:19px;margin:0 0 14px}.q{white-space:pre-wrap;margin:0 0 18px}label{display:block;font-size:13px;font-weight:700;margin:14px 0 6px}
textarea{width:100%;font:inherit;padding:10px 12px;border:1px solid #d9d9d4;border-radius:10px;background:#fff;resize:vertical}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px}button{font:inherit;font-weight:700;padding:11px 20px;border-radius:10px;border:1px solid #111;cursor:pointer}
.yes{background:#111;color:#fff}.no{background:#fff;color:#111}.pick{outline:3px solid #EF9F27;outline-offset:2px}button:disabled{opacity:.5;cursor:default}
.muted{color:#777;font-size:13px}.done{font-size:17px;font-weight:700}.err{color:#b42318;margin-top:12px}
</style></head><body><main><div class="card">`;
  const foot = `</div></main></body></html>`;
  if (!view) return `${head}<p class="done">${W.gone}</p>${foot}`;
  const top = `<p class="eyebrow">${esc(view.automation)}${view.test ? ` · ${W.test}` : ''}</p>${view.title ? `<h1>${esc(view.title)}</h1>` : ''}<div class="q">${esc(view.question)}</div>`;
  if (!view.open) return `${head}${top}<p class="done">${W.answered}${view.answer ? `: ${view.answer === 'yes' ? W.approve : W.reject}` : ''}</p>${foot}`;
  const keys = Object.keys(view.fields || {});
  const fields = keys.length
    ? `<p class="muted">${W.change}</p>${keys.map((k, i) => `<label for="f${i}">${esc(k)}</label><textarea id="f${i}" data-key="${esc(k)}" rows="${Math.min(14, Math.max(2, String(view.fields[k]).split('\n').length + 1))}">${esc(view.fields[k])}</textarea>`).join('')}`
    : '';
  const until = view.until ? `<p class="muted">${W.ends} ${esc(new Date(view.until).toLocaleString(he ? 'he-IL' : 'en-GB', { timeZone: 'Asia/Jerusalem', dateStyle: 'medium', timeStyle: 'short' }))}</p>` : '';
  const pick = preset === 'yes' || preset === 'no' ? preset : '';
  return `${head}${top}<form id="f">${fields}<label for="note">${W.note}</label><textarea id="note" rows="2"></textarea>
<div class="row"><button type="button" class="yes${pick === 'yes' ? ' pick' : ''}" data-a="yes">${W.approve}</button><button type="button" class="no${pick === 'no' ? ' pick' : ''}" data-a="no">${W.reject}</button></div>
<div class="err" id="err" hidden></div></form>${until}
<script>
(function(){var t=${js(token)};var W=${js({ yes: W.yes, no: W.no, failed: W.failed })};
var bs=document.querySelectorAll('button[data-a]');
bs.forEach(function(b){b.addEventListener('click',function(){var a=b.getAttribute('data-a');var fields={};
document.querySelectorAll('textarea[data-key]').forEach(function(x){fields[x.getAttribute('data-key')]=x.value;});
bs.forEach(function(x){x.disabled=true;});
fetch('/api/approvals',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:t,answer:a,fields:fields,note:document.getElementById('note').value})})
.then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});}).then(function(r){
if(r.ok){document.querySelector('.card').innerHTML='<p class="done">'+(a==='yes'?W.yes:W.no)+'</p>';return;}
var e=document.getElementById('err');e.textContent=(r.d&&r.d.error)||W.failed;e.hidden=false;bs.forEach(function(x){x.disabled=false;});
}).catch(function(){var e=document.getElementById('err');e.textContent=W.failed;e.hidden=false;bs.forEach(function(x){x.disabled=false;});});});});})();
</script>${foot}`;
}
