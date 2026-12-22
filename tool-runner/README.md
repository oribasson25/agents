# Tool runner

The Python that customers write for their chatbots' tools, their
automations' code steps and their cron jobs runs here, in a Vercel project of its own that holds
no secret of the platform's.

## Why a separate project

`api/run_tool.py` runs each tool in a child process whose environment holds
only the tool's own variables. That keeps `os.environ` clean, but on Linux a
process can still read `/proc/<pid>/environ` of any process running as the
same user — its parent included. On the platform's own deployment the parent
holds `DATABASE_URL`, `JWT_SECRET` and the provider keys, so customer code
running there is one file read away from all of them.

Here, the only secret in the environment is `TOOL_RUNNER_SECRET`, and all it
does is let the platform ask this project to run code. Reading it gets an
attacker exactly what they already had.

`tool-runner/api/run_tool.py` and `api/run_tool.py` are the same file; the
`accounts-security` probe fails if they differ. Change one, copy it over.

## Deploying it

1. In Vercel, create a new project from this repository and set its **Root
   Directory** to `tool-runner`. No framework, no build command.
2. In that project's environment variables set **only**
   `TOOL_RUNNER_SECRET` — a long random value (`openssl rand -hex 32`). Do not
   copy the platform's variables into it.
3. On the main project set:
   - `TOOL_RUNNER_URL` — the runner's address, e.g. `https://8legs-tool-runner.vercel.app`
   - `TOOL_RUNNER_SECRET` — the same value as in step 2.
4. Redeploy the main project. `api/_toolRunner.js` sends every run to
   `TOOL_RUNNER_URL` from then on; without it, runs fall back to the main
   project's own `/api/run-tool`.
5. Test a tool from the chatbot editor and a code step from an automation.

Until steps 2–4 are done, tool code does not run on any Vercel deployment of
the platform (production or preview): `api/_toolRunner.js` and
`api/run_tool.py` both refuse it beside the platform's secrets. In an
emergency, `ALLOW_LOCAL_TOOL_RUNNER=1` on the main project lifts that, and is
logged on every run. Set `TOOL_RUNNER_URL` and `TOOL_RUNNER_SECRET` for
preview as well as production, or tools are paused on previews.

A cron job's script asks for more than a tool does: `timeout_seconds` (up to
240, so `maxDuration` is 300 here) and `logs` (what it printed). Its code
calls the platform back at `/api/cron-call`, so this project has to reach the
platform's public address.

## Then rotate everything

Until step 4, any account that could edit a chatbot could run code beside the
platform's secrets, and before this change any signed-in account could. Treat
every secret the main project held as read:

- `JWT_SECRET` — signs everyone out; that is the point.
- The database password in `DATABASE_URL` (rotate it in Neon, then update the variable).
- The OpenRouter key.
- `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_SECRET`, the GitHub token and webhook secret.
- `CRON_SECRET`.
- `CONNECTIONS_KEY` — the stored secrets (connection tokens, the OpenRouter
  key, organizations' model keys, WhatsApp keys) are encrypted with it. If it
  was never set, the key was derived from `JWT_SECRET`. To rotate without
  breaking anything, in this order:
  1. Set a new `CONNECTIONS_KEY` (and, if one was set before, move the old
     value to `CONNECTIONS_KEY_PREVIOUS`). Redeploy. Old values still open.
  2. Redeploy. Vercel's cron calls `/api/admin/reseal` every 10 minutes and
     seals anything under an older key again (the log line `[reseal]` shows
     the counts). As the platform admin you can also `GET` it to see the
     counts, or `POST` it to do it at once.
  3. Only then rotate `JWT_SECRET`. If anything was missed, setting
     `JWT_SECRET_PREVIOUS` to the old value lets it still be read.
  4. Remove `CONNECTIONS_KEY_PREVIOUS` / `JWT_SECRET_PREVIOUS` once
     `GET /api/admin/reseal` shows nothing older.

Afterwards, look through the Vercel logs for calls to `/api/run-tool` that did
not come from the platform (anything before this change that carried an
`Authorization` header).

## What this still does not isolate

Two customers' runs that land on the same warm instance share a machine and a
user. Each process asks the kernel to close its memory and environment to the
others (`prctl(PR_SET_DUMPABLE, 0)`), which matters most for a cron job: while
it runs, its memory holds a key that acts as the organization's admin. What is
left: the variables a run was started with can be read in the moment before it
closes, and files in `/tmp` can be tampered with. Package folders are fingerprinted and reinstalled
if anything changes between runs, which catches tampering that happens between
runs but not during one. Full isolation needs a sandbox per run (Vercel
Sandbox, Firecracker, E2B).
