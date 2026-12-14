/**
 * Global variables (api/_orgVars.js, api/org/variables.js): values an
 * organization's admin sets once that every AI Agent and automation of it uses.
 *
 *   - every member reads the list; only the organization's admin changes it;
 *     another organization reaches none of it;
 *   - a secret is sealed in the database and its value never comes back out,
 *     to the admin included; it is only replaced, and becomes visible only
 *     with a new value;
 *   - Python tools get every variable in their environment, under the tool's
 *     own; a prompt gets {{vars.NAME}} filled for visible ones only;
 *   - what a tool hands back has secret values masked (model, log, editor);
 *   - automations take {{vars.NAME}}, code steps get them, run logs mask them.
 *
 * Run: node --import ./probes/stub-db.mjs probes/org-vars-probe.mjs
 */
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
process.env.JWT_SECRET = 'org-vars-probe-secret';
process.env.APP_URL = 'https://platform.test';
delete process.env.TOOL_RUNNER_URL;
delete process.env.TOOL_RUNNER_SECRET;
process.env.ALLOW_LOCAL_TOOL_RUNNER = '1';

let failed = 0;
let passed = 0;
const check = (label, ok, detail = '') => {
  if (ok) passed++; else failed++;
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n    ${detail}` : ''}`);
};

const { signJWT } = await import(`${ROOT}/api/_auth.js`);
const { isSealed } = await import(`${ROOT}/api/_connections.js`);

/* ── an in-memory platform ──────────────────────────────────────────────── */
const db = {
  users: [
    { id: 'a', username: 'acme-admin', org_id: 'o1', org_role: 'admin', org_access: 'edit' },
    { id: 'e', username: 'editor', org_id: 'o1', org_role: 'member', org_access: 'edit' },
    { id: 'v', username: 'viewer', org_id: 'o1', org_role: 'member', org_access: 'view' },
    { id: 'x', username: 'stranger', org_id: 'o2', org_role: 'admin', org_access: 'edit' },
  ].map(u => ({ is_admin: false, must_change_password: false, token_version: 0, ...u })),
  agents: [{ id: 'ag1', org_id: 'o1', user_id: 'a', data: { id: 'ag1', name: 'Sales', tools: [
    { name: 'lookup', code: 'def run(**k):\n    return "saved"', envVars: [{ key: 'MODE', value: 'live' }, { key: 'SUPPORT_PHONE', value: '' }] },
  ] } }],
  vars: [],
  errors: [],
};
const userById = (id) => db.users.find(u => u.id === id);
const shown = (v) => ({ ...v, updated_by_name: (userById(v.updated_by) || {}).username || null });

globalThis.__db = (text, p) => {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.startsWith('select u.id, u.username, u.is_admin, u.org_id, u.org_role')) {
    const u = userById(p[0]);
    return u ? [{ ...u, org_name: u.org_id, org_kind: 'organization' }] : [];
  }
  if (t.startsWith('select id, org_id, user_id from agents where id')) return db.agents.filter(a => a.id === p[0]);
  if (t.startsWith('select level from access_grants')) return [];
  if (t.startsWith('select data, org_id from agents where id')) return db.agents.filter(a => a.id === p[0]);
  if (t.startsWith('select id, data from org_tools where org_id')) return [];

  if (t.startsWith('select v.id, v.name, v.secret, v.value, v.description, v.updated_at, u.username as updated_by_name from org_variables v left join users u on u.id = v.updated_by where v.org_id')) {
    return db.vars.filter(v => v.org_id === p[0]).sort((x, y) => x.name.localeCompare(y.name)).map(shown);
  }
  if (t.startsWith('select v.id, v.name, v.secret, v.value, v.description, v.updated_at, u.username as updated_by_name from org_variables v left join users u on u.id = v.updated_by where v.id')) {
    return db.vars.filter(v => v.id === p[0]).map(shown);
  }
  if (t.startsWith('select id, org_id, secret, value, description from org_variables where id')) return db.vars.filter(v => v.id === p[0]);
  if (t.startsWith('select id from org_variables where org_id = ? and name = ? and id <> ?')) return db.vars.filter(v => v.org_id === p[0] && v.name === p[1] && v.id !== p[2]);
  if (t.startsWith('select count(*)::int as n from org_variables')) return [{ n: db.vars.filter(v => v.org_id === p[0]).length }];
  if (t.startsWith('insert into org_variables')) {
    const [id, org_id, name, secret, value, description, created_by, updated_by] = p;
    db.vars.push({ id, org_id, name, secret, value, description, created_by, updated_by, updated_at: new Date().toISOString() });
    return [];
  }
  if (t.startsWith('update org_variables set name')) {
    const [name, secret, value, description, updated_by, id, org] = p;
    const v = db.vars.find(x => x.id === id && x.org_id === org);
    if (v) Object.assign(v, { name, secret, value, description, updated_by, updated_at: new Date().toISOString() });
    return [];
  }
  if (t.startsWith('delete from org_variables where id')) {
    const i = db.vars.findIndex(v => v.id === p[0] && v.org_id === p[1]);
    return i < 0 ? [] : db.vars.splice(i, 1).map(v => ({ id: v.id }));
  }
  if (t.startsWith('select name, secret, value from org_variables where org_id')) return db.vars.filter(v => v.org_id === p[0]);
  if (t.startsWith('select v.name, v.secret, v.value from org_variables v join agents a')) {
    const ag = db.agents.find(a => a.id === p[0]);
    return ag ? db.vars.filter(v => v.org_id === ag.org_id) : [];
  }
  if (t.startsWith('insert into error_log')) { db.errors.push(p); return []; }
  if (t.startsWith('delete from error_log')) return [];
  throw new Error('unrouted: ' + t.slice(0, 120));
};

const tokenOf = (id) => `Bearer ${signJWT({ userId: id, username: userById(id).username, tv: 0, exp: Math.floor(Date.now() / 1000) + 600 })}`;
async function call(file, method, { as, query = {}, body } = {}) {
  const { default: handler } = await import(`${ROOT}/api/${file}`);
  const res = { statusCode: 200, payload: undefined,
    status(c) { this.statusCode = c; return this; }, json(v) { this.payload = v; return this; }, setHeader() {}, end() { return this; } };
  await handler({ method, query, body, headers: { authorization: as ? tokenOf(as) : '', host: 'platform.test' } }, res);
  return res;
}
const put = (as, variable) => call('org/variables.js', 'PUT', { as, body: { variable } });
const list = async (as) => (await call('org/variables.js', 'GET', { as })).payload;
const KEY = 'sk-live-ABCDEF123456';

/* ── who may do what ────────────────────────────────────────────────────── */
let r = await put('a', { name: 'SUPPORT_PHONE', value: '+972-3-555-0100', description: 'The front desk' });
check('the admin creates a visible variable', r.statusCode === 200 && r.payload.variable.value === '+972-3-555-0100' && db.vars.length === 1, JSON.stringify(r.payload));
r = await put('a', { name: 'CRM_KEY', secret: true, value: KEY });
const crm = db.vars.find(v => v.name === 'CRM_KEY');
check('and a secret one, sealed in the database', r.statusCode === 200 && crm && crm.secret === true && isSealed(crm.value) && !crm.value.includes(KEY), crm && crm.value);
check('whose value does not come back, even to the admin who set it', !JSON.stringify(r.payload).includes(KEY) && r.payload.variable.value === '' && r.payload.variable.hasValue === true);
let l = await list('a');
check('the admin\'s list has it as set, without its value', l.canEdit === true && !JSON.stringify(l).includes(KEY) && l.variables.find(v => v.name === 'CRM_KEY').hasValue === true, JSON.stringify(l));
l = await list('v');
check('a member sees the list (visible values, never a secret\'s) but may not change it',
  l.canEdit === false && l.variables.length === 2 && l.variables.find(v => v.name === 'SUPPORT_PHONE').value === '+972-3-555-0100' && !JSON.stringify(l).includes(KEY));
check('an editor who is not the admin may not create one', (await put('e', { name: 'NOPE', value: '1' })).statusCode === 403 && db.vars.length === 2);
check('nor change one', (await put('e', { id: crm.id, name: 'CRM_KEY', secret: false, value: 'mine' })).statusCode === 403 && crm.secret === true);
check('nor delete one', (await call('org/variables.js', 'DELETE', { as: 'e', query: { id: crm.id } })).statusCode === 403 && db.vars.length === 2);
check('another organization sees none of them', (await list('x')).variables.length === 0);
check('nor changes one by its id', (await put('x', { id: crm.id, name: 'CRM_KEY', secret: false, value: 'stolen' })).statusCode === 404 && crm.secret === true);
check('nor deletes one', (await call('org/variables.js', 'DELETE', { as: 'x', query: { id: crm.id } })).statusCode === 404 && db.vars.length === 2);
check('nobody signed in reads anything', (await call('org/variables.js', 'GET', {})).statusCode === 401);

/* ── the rules of a value ───────────────────────────────────────────────── */
check('a name with a space is refused', (await put('a', { name: 'MY KEY', value: '1' })).statusCode === 400);
check('so is one starting with a digit', (await put('a', { name: '1KEY', value: '1' })).statusCode === 400);
check('a second variable of the same name is refused', (await put('a', { name: 'CRM_KEY', value: 'x' })).statusCode === 409);
check('a new secret needs a value', (await put('a', { name: 'EMPTY_SECRET', secret: true })).statusCode === 400);
check('a value over 8000 characters is refused', (await put('a', { name: 'BIG', value: 'x'.repeat(8001) })).statusCode === 400);
const sealedBefore = crm.value;
r = await put('a', { id: crm.id, name: 'CRM_KEY', secret: true, description: 'The CRM' });
check('changing a secret without a value keeps the one it has', r.statusCode === 200 && crm.value === sealedBefore && crm.description === 'The CRM');
r = await put('a', { id: crm.id, name: 'CRM_KEY', secret: false });
check('a secret does not become visible without a new value (that would show the old one)', r.statusCode === 400 && crm.secret === true, JSON.stringify(r.payload));
r = await put('a', { id: crm.id, name: 'CRM_KEY', value: 'sk-live-ROTATED-999' });
check('a change that leaves out whether it is secret keeps it secret, and its description', r.statusCode === 200 && crm.secret === true && isSealed(crm.value) && crm.value !== sealedBefore && crm.description === 'The CRM' && !JSON.stringify(r.payload).includes('ROTATED'), JSON.stringify(r.payload));
r = await put('a', { id: crm.id, name: 'CRM_KEY', secret: true, value: KEY, description: 'The CRM' });
const phone = db.vars.find(v => v.name === 'SUPPORT_PHONE');
r = await put('a', { id: phone.id, name: 'SUPPORT_PHONE', secret: true, description: 'The front desk' });
check('a visible one turned secret without a value has its value sealed', r.statusCode === 200 && phone.secret && isSealed(phone.value) && r.payload.variable.value === '');
r = await put('a', { id: phone.id, name: 'SUPPORT_PHONE', secret: false, value: '+972-3-555-0100' });
check('and back, with a new value, is plain again', r.statusCode === 200 && phone.secret === false && phone.value === '+972-3-555-0100');
r = await put('a', { name: 'TEMP', value: 'x' });
check('the admin deletes one', (await call('org/variables.js', 'DELETE', { as: 'a', query: { id: r.payload.variable.id } })).statusCode === 200 && !db.vars.some(v => v.name === 'TEMP'));
await put('a', { name: 'SHORT', secret: true, value: 'abc' });

/* ── what agents get ────────────────────────────────────────────────────── */
const V = await import(`${ROOT}/api/_orgVars.js`);
const vars = await V.orgVarsForAgent('ag1');
check('an agent\'s organization\'s variables, secret ones opened for use', vars.values.CRM_KEY === KEY && vars.values.SUPPORT_PHONE === '+972-3-555-0100' && vars.secrets.includes(KEY));
check('the ones fit for a prompt leave the secrets out', vars.plain.SUPPORT_PHONE === '+972-3-555-0100' && !('CRM_KEY' in vars.plain));
check('another organization\'s agent gets nothing', Object.keys((await V.orgVarsForAgent('nope')).values).length === 0);

const agent = { basePrompt: 'Call us on {{vars.SUPPORT_PHONE}}. Key: {{ vars.CRM_KEY }}. Unknown: {{vars.NOPE}}.', skills: [{ name: 's', prompt: 'Phone: {{ vars.SUPPORT_PHONE }}' }] };
const filled = V.withPromptVars(agent, vars);
check('a prompt gets a visible variable\'s value', filled.basePrompt.startsWith('Call us on +972-3-555-0100.') && filled.skills[0].prompt === 'Phone: +972-3-555-0100', filled.basePrompt);
check('never a secret\'s: the reference stays as written', filled.basePrompt.includes('{{ vars.CRM_KEY }}') && !filled.basePrompt.includes(KEY) && filled.basePrompt.includes('{{vars.NOPE}}'));
check('and the agent itself is not changed', agent.basePrompt.includes('{{vars.SUPPORT_PHONE}}'));

const env = V.toolEnv({ MODE: 'live', SUPPORT_PHONE: '', OWN_EMPTY: '', CRM_KEY: 'tool-own' }, vars);
check('a tool\'s environment has every global variable', env.SUPPORT_PHONE === '+972-3-555-0100' && env.MODE === 'live');
check('a tool\'s own value wins; its own empty one does not hide a global one', env.CRM_KEY === 'tool-own' && env.SUPPORT_PHONE !== '' && env.OWN_EMPTY === '');
check('masking reaches into text and JSON, and leaves values too short to be safe',
  V.maskVarSecrets(`key=${KEY}`, vars.secrets) === 'key=••••••'
  && JSON.stringify(V.maskVarSecrets({ a: [KEY, { b: `x${KEY}` }] }, vars.secrets)) === '{"a":["••••••",{"b":"x••••••"}]}'
  && V.maskVarSecrets('abc', vars.secrets) === 'abc');

/* ── a Python tool, on a channel and in the editor ──────────────────────── */
const sent = [];
let answer = { result: `the key is ${KEY}` };
globalThis.fetch = async (url, opts) => {
  sent.push({ url, body: JSON.parse(opts.body) });
  return new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } });
};
const { runPythonTool } = await import(`${ROOT}/api/_agentRunner.js`);
const tool = db.agents[0].data.tools[0];
let out = await runPythonTool(tool, {}, { agentId: 'ag1', baseUrl: 'https://platform.test' });
check('a channel\'s tool run has the global variables in its environment, under the tool\'s own',
  sent[0] && sent[0].body.env_vars.CRM_KEY === KEY && sent[0].body.env_vars.SUPPORT_PHONE === '+972-3-555-0100' && sent[0].body.env_vars.MODE === 'live', JSON.stringify(sent[0] && sent[0].body.env_vars));
check('and what it hands back reaches the model with the secret masked', out.result === 'the key is ••••••', out.result);
answer = { error: `401 for ${KEY}` };
out = await runPythonTool(tool, {}, { agentId: 'ag1', baseUrl: 'https://platform.test' });
check('so does a failure, in the answer and in the error log', out.error === '401 for ••••••' && !JSON.stringify(db.errors).includes(KEY), JSON.stringify(out));

answer = { result: `editor sees ${KEY}` };
r = await call('tool-run.js', 'POST', { as: 'a', body: { agentId: 'ag1', toolName: 'lookup', code: 'def run(**k):\n    return 1', inputs: {}, env_vars: { MODE: 'test' } } });
const last = sent[sent.length - 1];
check('the editor\'s Run has them too', last.body.env_vars.CRM_KEY === KEY && last.body.env_vars.MODE === 'test', JSON.stringify(last.body.env_vars));
check('and shows what came back with the secret masked, to the admin as well', r.payload.result === 'editor sees ••••••', JSON.stringify(r.payload));

/* ── automations ────────────────────────────────────────────────────────── */
const spec = await import(`${ROOT}/api/_automationSpec.js`);
check('{{vars.NAME}} fills from the organization\'s variables in a step', spec.resolve('Bearer {{vars.CRM_KEY}}', { vars: vars.values }) === `Bearer ${KEY}`);
const def = { name: 'x', trigger: { type: 'manual' }, steps: [{ id: 'http_1', type: 'http', config: { url: 'https://api.test/{{vars.SUPPORT_PHONE}}', method: 'GET' } }], edges: [{ from: 'trigger', to: 'http_1' }] };
const checked = spec.checkAutomation(def);
check('and is not taken for a step that does not exist', !(checked.warnings || []).some(w => /vars/.test(w)), JSON.stringify(checked.warnings));
check('no step may be called "vars"', (spec.checkAutomation({ ...def, steps: [{ ...def.steps[0], id: 'vars' }], edges: [{ from: 'trigger', to: 'vars' }] }).errors || []).some(e => /reserved/.test(e)));

const steps = await import(`${ROOT}/api/_automationSteps.js`);
sent.length = 0;
answer = { result: JSON.stringify({ __8legs: true, value: 'ok', printed: '' }) };
await steps.runStep({ id: 'code_1', type: 'code', config: {} }, { code: 'def run(**k):\n    return 1', inputs: [] },
  { vars: vars.values, secrets: { CRM_KEY: 'automation-own', OTHER: 'y' }, baseUrl: 'https://platform.test', fetch: globalThis.fetch, hardDeadline: Date.now() + 60000 });
check('a code step gets them, the automation\'s own secrets winning', sent[0] && sent[0].body.env_vars.SUPPORT_PHONE === '+972-3-555-0100' && sent[0].body.env_vars.CRM_KEY === 'automation-own' && sent[0].body.env_vars.OTHER === 'y', JSON.stringify(sent[0] && sent[0].body.env_vars));

const engine = await import(`${ROOT}/api/_automationEngine.js`);
const recorded = [];
const result = await engine.advance({
  definition: { steps: [{ id: 'set_1', type: 'set', config: { fields: [{ key: 'auth', value: 'Bearer {{vars.CRM_KEY}}' }, { key: 'phone', value: '{{vars.SUPPORT_PHONE}}' }] } }], edges: [{ from: 'trigger', to: 'set_1' }] },
  input: {}, state: engine.freshState(),
  ctx: { vars: vars.values, secrets: {}, masks: { k: KEY }, recordStep: async (rec) => { recorded.push(rec); } },
});
const rec = recorded[0] || {};
check('a run uses them, and its log masks the secret ones', result.status === 'done' && rec.status === 'done' && !JSON.stringify(rec).includes(KEY) && JSON.stringify(rec.output).includes('+972-3-555-0100'), JSON.stringify({ result, rec }));

/* ── through MCP, as the person who connected it, against the real endpoint ── */
{
  const M = await import(`${ROOT}/api/_mcpTools.js`);
  const { platformApi } = await import(`${ROOT}/api/_mcpDispatch.js`);
  const as = (userId) => {
    const ctx = M.toolContext({ api: platformApi({ userId, req: { headers: { host: 'platform.test' } } }), user: { userId }, req: { headers: { host: 'platform.test' } } });
    return async (name, args = {}) => {
      try { return { text: await M.toolByName.get(name).run(ctx, args), isError: false }; }
      catch (e) { return { text: e.message, isError: e instanceof M.ToolError ? true : `crash: ${e.stack}` }; }
    };
  };
  const admin = as('a');
  let o = await admin('list_global_variables');
  check('MCP lists them for the admin: names, visible values, how to use them, never a secret\'s value',
    o.isError === false && /"you_can_change_them": true/.test(o.text) && /CRM_KEY/.test(o.text) && /\+972-3-555-0100/.test(o.text) && /os\.environ/.test(o.text) && !o.text.includes(KEY), o.text);
  o = await admin('set_global_variable', { name: 'WEATHER_KEY', value: 'wx-key-777777', secret: true, description: 'Weather API' });
  const wx = db.vars.find(v => v.name === 'WEATHER_KEY');
  check('MCP sets a secret, sealed like the screen does', o.isError === false && wx && wx.secret && isSealed(wx.value) && !o.text.includes('wx-key-777777'), o.text);
  o = await admin('set_global_variable', { name: 'WEATHER_KEY', description: 'Weather API (Open-Meteo)' });
  check('and changes its description without touching the value', o.isError === false && db.vars.find(v => v.name === 'WEATHER_KEY').value === wx.value && wx.description === 'Weather API (Open-Meteo)', o.text);
  o = await admin('set_global_variable', { name: 'WEATHER_KEY', secret: false });
  check('a secret made visible without a new value is refused through MCP too', o.isError === true && wx.secret === true, o.text);
  o = await as('v')('set_global_variable', { name: 'SNEAKY', value: '1' });
  check('a member is told only the admin may change them, and nothing is written', o.isError === true && /admin/.test(o.text) && !db.vars.some(v => v.name === 'SNEAKY'), o.text);
  o = await as('v')('list_global_variables');
  check('but reads them', o.isError === false && /"you_can_change_them": false/.test(o.text) && /WEATHER_KEY/.test(o.text) && !o.text.includes('wx-key-777777'), o.text);
  o = await as('x')('list_global_variables');
  check('another organization\'s admin sees none of them', /no global variables yet/.test(o.text), o.text);
  o = await admin('delete_global_variable', { variable: 'WEATHER_KEY' });
  check('MCP deletes one by its name', o.isError === false && !db.vars.some(v => v.name === 'WEATHER_KEY'), o.text);
  const G = await import(`${ROOT}/api/_mcpGuide.js`);
  check('and the MCP is told to look there before asking for a key, and how tools and prompts read them',
    /list_global_variables/.test(G.SERVER_INSTRUCTIONS) && /os\.environ\["NAME"\]/.test(G.SERVER_INSTRUCTIONS)
    && /global variable/.test(M.toolByName.get('update_chatbot').inputSchema.properties.base_prompt.description)
    && /os\.environ/.test(M.toolByName.get('update_chatbot').inputSchema.properties.tools.items.properties.code.description));
}

console.log(`\norg-vars-probe: ${passed} passed${failed ? `, ${failed} failed` : ''}`);
process.exit(failed ? 1 : 0);
