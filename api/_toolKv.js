/*
 * A Python tool reads and writes the conversation's details (its KV,
 * api/_sessionMeta.js) through `kv`, a plain dict:
 *
 *     def run(order_id):
 *         kv["last_order"] = order_id
 *         return kv.get("customer_name", "")
 *
 * The code runner knows nothing of conversations (it runs apart from the
 * platform, tool-runner/), so the platform does it around the code: a few
 * lines added after the tool's own (its line numbers stay as written) make
 * `kv` from the details as they stand and wrap run(), so that what it
 * returns comes back with what it changed in `kv`. Only a tool whose code
 * mentions kv is wrapped.
 *
 * Values kept are text, numbers or true/false; None (or `del kv[key]`) takes
 * a key off; anything else is kept as its JSON text.
 */

const MARK = '__8LEGS_KV__:';

/** Whether a tool's code uses kv (and so is run wrapped). */
export const usesKv = (code) => /\bkv\b/.test(String(code || ''));

/** The tool's code with kv made from `known` and run() wrapped. */
export function withKv(code, known = {}) {
  const b64 = Buffer.from(JSON.stringify(known && typeof known === 'object' ? known : {}), 'utf8').toString('base64');
  return `${String(code || '')}

# ── 8Legs: kv, this conversation's details (added by the platform) ──
import json as __legs_json, base64 as __legs_b64
kv = __legs_json.loads(__legs_b64.b64decode("${b64}").decode("utf-8"))
__legs_kv_before = dict(kv)
__legs_user_run = globals().get("run")
def __legs_kv_value(v):
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    try:
        return __legs_json.dumps(v, ensure_ascii=False, default=str)
    except Exception:
        return str(v)
if callable(__legs_user_run):
    def run(**inputs):
        __legs_r = __legs_user_run(**inputs)
        __legs_now = kv if isinstance(kv, dict) else {}
        __legs_set = {}
        __legs_remove = [k for k in __legs_kv_before if k not in __legs_now]
        for k, v in __legs_now.items():
            v = __legs_kv_value(v)
            if v is None:
                __legs_remove.append(str(k))
            elif k not in __legs_kv_before or __legs_kv_before[k] != v:
                __legs_set[str(k)] = v
        return "${MARK}" + __legs_json.dumps({"result": str(__legs_r), "set": __legs_set, "remove": __legs_remove}, ensure_ascii=False)
`;
}

/**
 * What a wrapped tool returned: `{ result, change }`, change being
 * `{ set, remove }` or null. A result that does not carry the mark (the code
 * failed, or was not wrapped) comes back as it is.
 */
export function kvResult(result) {
  const s = typeof result === 'string' ? result : String(result ?? '');
  if (!s.startsWith(MARK)) return { result: s, change: null };
  try {
    const d = JSON.parse(s.slice(MARK.length));
    const set = d && d.set && typeof d.set === 'object' && !Array.isArray(d.set) ? d.set : {};
    const remove = d && Array.isArray(d.remove) ? d.remove.filter((k) => typeof k === 'string') : [];
    return { result: String(d && d.result !== undefined ? d.result : ''), change: Object.keys(set).length || remove.length ? { set, remove } : null };
  } catch {
    return { result: s.slice(MARK.length), change: null };
  }
}
