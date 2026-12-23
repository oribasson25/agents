/**
 * What a cron job's script finds around it: the Python `legs` object, and the
 * few lines that run the script (api/_cronJobs.js hands this to the tool
 * runner as the code to run, and the script itself as one of its inputs).
 *
 * `legs` is how a script reaches the platform: every call is one POST to
 * /api/cron-call with the run's own key (api/cron-call.js), which works only
 * while the run is on. What it can do is there, not here: this file is only
 * the shape of it in Python.
 *
 * The script runs from top to bottom as a program does. One that only
 * defines run() or main() and never calls it has it called.
 *
 * The standard library only: a script's packages are its own.
 */
export const CRON_PYTHON = String.raw`
import ast, asyncio, base64, inspect, json, linecache, mimetypes, os, sys, time, traceback, types
import urllib.error, urllib.parse, urllib.request

FILE = "script.py"


class LegsError(Exception):
    """8Legs refused or could not do something. str(e) says why; e.status is the HTTP status."""

    __module__ = "legs"

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Table:
    """One of the organization's tables: legs.table("Leads")."""

    PAGE = 500

    def __init__(self, legs, name):
        self._legs, self._name, self._found = legs, str(name), None

    def _table(self):
        if self._found is None:
            tables = self._legs.request("GET", "tables").get("tables") or []
            want = self._name.strip().casefold()
            match = [t for t in tables if t.get("id") == self._name] or [t for t in tables if str(t.get("name", "")).strip().casefold() == want]
            if not match:
                names = ", ".join(str(t.get("name")) for t in tables) or "none"
                raise LegsError(f'There is no table called "{self._name}". The tables: {names}.', 404)
            if len(match) > 1:
                raise LegsError(f'There are {len(match)} tables called "{self._name}": use the id of one ({", ".join(t["id"] for t in match)}).', 409)
            self._found = match[0]
        return self._found

    @property
    def id(self):
        return self._table()["id"]

    @property
    def name(self):
        return self._table().get("name")

    @property
    def columns(self):
        return self._table().get("columns") or []

    def rows(self, search="", where=None, limit=None):
        """The rows, as dicts by column name, each with its "_id". search: text anywhere in the row; where: {"column": value}."""
        unknown = [k for k in (where or {}) if k != "_id" and k not in [c.get("name") for c in self.columns]]
        if unknown:
            raise LegsError(f'"{unknown[0]}" is not a column of "{self.name}". Its columns: {", ".join(str(c.get("name")) for c in self.columns)}.')
        out, offset = [], 0
        while True:
            page = self._legs.request("GET", "tables/" + urllib.parse.quote(self.id, safe=""), query={"q": search or "", "limit": self.PAGE, "offset": offset})
            got = page.get("rows") or []
            for r in got:
                row = self._named(r)
                if where and not all(_same(row.get(k), v) for k, v in where.items()):
                    continue
                out.append(row)
                if limit is not None and len(out) >= limit:
                    return out
            offset += len(got)
            if len(got) < self.PAGE or offset >= int(page.get("total") or 0):
                return out

    def add(self, row):
        """Adds a row ({"column": value}), or each of a list of them. Returns it with its "_id"."""
        if isinstance(row, (list, tuple)):
            return [self.add(r) for r in row]
        return self._saved(self._legs.request("POST", self._rows(), body={"row": _row(row)}))

    def update(self, row, changes):
        """Changes some columns of a row (the row itself, or its "_id"); the others stay."""
        return self._saved(self._legs.request("PUT", self._rows(), body={"rowId": _row_id(row), "row": _row(changes)}))

    def delete(self, row):
        """Removes a row (the row itself, or its "_id")."""
        self._legs.request("DELETE", self._rows(), query={"rowId": _row_id(row)})

    def _rows(self):
        return "tables/" + urllib.parse.quote(self.id, safe="") + "/rows"

    def _named(self, row):
        """A stored row (kept by each column's key) by the columns' names; a column with nothing in it is None."""
        data = row.get("data") or {}
        return {**{c.get("name"): data.get(c.get("key")) for c in self.columns}, "_id": row.get("id")}

    def _saved(self, got):
        for key, why in (("unknown", "is not a column of it"), ("refused", "does not fit its column")):
            for item in got.get(key) or []:
                label = item if isinstance(item, str) else (item.get("column") or item.get("name") or json.dumps(item, ensure_ascii=False))
                print(f'legs: table "{self.name}": "{label}" {why}, so it was not saved', file=sys.stderr)
        return self._named(got)


def _same(a, b):
    text = lambda v: "" if v is None else str(v).strip()
    return a == b or text(a) == text(b)


def _row(row):
    if not isinstance(row, dict):
        raise LegsError('A row is a dict of column name to value, like {"Name": "Dana"}.')
    return {k: v for k, v in row.items() if k != "_id"}


def _row_id(row):
    found = row.get("_id") if isinstance(row, dict) else row
    if not found:
        raise LegsError('Which row? Give the row that rows() returned, or its "_id".')
    return str(found)


class Legs(types.ModuleType):
    """The platform, for a script: legs.table("Leads").rows(), legs.ai("…"), legs.list_chatbots(), legs.api("tool", …)."""

    LegsError = LegsError

    def __init__(self, base, token, job):
        super().__init__("legs")
        self._base, self._token = base.rstrip("/"), token
        self.job = job
        self._opener = urllib.request.build_opener(_NoRedirect)

    # ── one call ──

    def _call(self, op, **body):
        data = json.dumps({"op": op, **body}, default=str).encode("utf-8")
        moved = 0
        waited = 0
        while True:
            request = urllib.request.Request(self._base + "/api/cron-call", data=data, method="POST", headers={
                "Authorization": "Bearer " + self._token, "Content-Type": "application/json", "User-Agent": "8legs-cron"})
            try:
                with self._opener.open(request, timeout=285) as response:
                    return json.loads(response.read().decode("utf-8") or "null")
            except urllib.error.HTTPError as e:
                raw = e.read().decode("utf-8", "replace")
                if e.code in (301, 302, 307, 308) and moved < 2 and self._moved(e.headers.get("Location")):
                    moved += 1
                    continue
                if e.code == 429 and waited < 4:
                    waited += 1
                    try:
                        pause = float(e.headers.get("Retry-After") or 5)
                    except ValueError:
                        pause = 5
                    time.sleep(max(1, min(20, pause)))
                    continue
                try:
                    said = json.loads(raw)
                    message = said.get("error") if isinstance(said, dict) else None
                except ValueError:
                    message = None
                if isinstance(message, dict):
                    message = message.get("message")
                raise LegsError(message or f"8Legs answered {e.code}", e.code) from None
            except urllib.error.URLError as e:
                raise LegsError(f"8Legs could not be reached: {e.reason}") from None
            except TimeoutError:
                raise LegsError("8Legs did not answer in time") from None

    def _moved(self, location):
        """Follows the platform from one of its own addresses to the other (8legs.ai, www.8legs.ai), and nowhere else."""
        to, was = urllib.parse.urlsplit(location or ""), urllib.parse.urlsplit(self._base)
        bare = lambda host: (host or "").lower().removeprefix("www.")
        if to.scheme != "https" or not to.netloc or bare(to.hostname) != bare(was.hostname):
            return False
        self._base = "https://" + to.netloc
        return True

    # ── everything the platform can do ──

    def api(self, tool, /, **args):
        """Runs any 8Legs tool (the ones Claude has over MCP). Returns its answer: parsed when it is JSON, text otherwise."""
        got = self._call("tool", tool=tool, args=args)
        return got["data"] if got.get("data") is not None else got.get("text", "")

    def tools(self):
        """The tools legs.api can run, each with its name, description and inputSchema."""
        return self._call("tools")["tools"]

    def request(self, method, path, query=None, body=None):
        """One of the platform's own endpoints, as the screens call it: legs.request("GET", "tables")."""
        return self._call("request", method=method, path=path, query=query, body=body).get("data")

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)

        def tool(**args):
            return self.api(name, **args)

        tool.__name__ = name
        return tool

    # ── the ones scripts use most ──

    def table(self, name):
        return Table(self, name)

    def _step(self, type, **config):
        return self._call("step", type=type, config={k: v for k, v in config.items() if v is not None})["output"]

    def ai(self, prompt, json=False, model=""):
        """Asks a model. Returns its text, or with json=True the value it answered with."""
        out = self._step("ai", prompt=str(prompt), json=bool(json), model=model)
        return out if json else out.get("text", "")

    def ask(self, chatbot, message, variables=None):
        """Asks one of the organization's AI Agents and returns what it answers. variables fill its {{variables}}."""
        return self._step("agent", agent=chatbot, message=str(message), variables=variables or {}).get("text", "")

    def email(self, to, subject, body="", html=False, cc=None, attachments=None, connection=""):
        """Sends an email. to: an address or a list; html=True when the body is HTML; attachments: file paths, or (name, bytes)
        pairs; connection: which mailbox, when several are connected."""
        return self._step("email", to=to, subject=str(subject), body=str(body), html=bool(html), cc=cc,
                          attachments=[_file(f) for f in (attachments if isinstance(attachments, list) else [attachments])] if attachments else None,
                          connection=connection)

    def search_email(self, query="", limit=10, connection=""):
        """Messages in a connected mailbox that match a search, newest first (the mailbox's own search words: from:, subject:, newer_than:1d)."""
        return self._step("email_search", query=query, limit=limit, connection=connection).get("messages") or []

    def whatsapp(self, to, text, connection=""):
        """Sends a WhatsApp message. to: a phone number with a country code, or a group's id; connection: which number, when several are connected."""
        return self._step("whatsapp", to=str(to), text=str(text), connection=connection)

    def read_document(self, document, mode="auto"):
        """The text of a PDF, a scan, a photo, a Word file or a spreadsheet: a link, a file path, or a (name, bytes) pair.
        Returns {"text", …}, with "rows" for a spreadsheet."""
        if not (isinstance(document, str) and document.lower().startswith(("http://", "https://"))):
            document = _file(document)
        return self._step("ocr", document=document, mode=mode)

    def sql(self, query, params=None, connection="", limit=500, timeout=30):
        """Runs one query on a connected database (PostgreSQL, MySQL or SQL Server). Values go in params and the query
        names them :name — never put them into the query's text. Returns {"rows", "first", "count", "rowCount", "columns"}."""
        return self._step("sql", query=str(query), params=params or {}, connection=connection, limit=int(limit), timeout=timeout)

    def browser(self, url, actions=None, timeout=60):
        """Opens a site in a headless browser and does actions in turn: {"do": "fill", "selector": "#email", "value": "…"},
        click, select, check, press, wait, goto, read (with "name"), read_table, screenshot. Returns
        {"url", "title", "text", "data": {name: what was read}}."""
        return self._step("browser", url=str(url), actions=actions or [], timeout=timeout)

    def document(self, template, values=None, file_name=""):
        """A document from one of the organization's templates (Document templates): its {{marks}} filled with values
        (a dict; a list for a {{#list}}). Returns {"file": {"name", "mime", "data" (base64)}, "name", "size", "link"}:
        the link downloads it for 30 days."""
        return self._step("document", template=str(template), values=values or {}, fileName=str(file_name or ""))

    def mcp(self, server, tool, arguments=None, **more):
        """Runs a tool of one of the organization's MCP servers (the MCP screen in 8Legs): legs.mcp("Linear", "create_issue",
        title="…", teamId="…"). Returns {"text", "data", "isError", "content", "server", "tool"}: data is the tool's structured
        answer, or its text read as JSON when it is JSON. Raises LegsError when the tool failed."""
        args = dict(arguments or {})
        args.update(more)
        return self._step("mcp", server=str(server), tool=str(tool), arguments=args)

    def run_automation(self, automation, input=None):
        """Runs a published automation and returns {"status", "output", "run_id"}: output is what its Output step gave. Raises LegsError if it failed."""
        return self._call("automation", automation=automation, input=input or {})


def _file(f):
    """A file for the platform: a path, or a (name, bytes) pair, as {"name", "mime", "data"}."""
    if isinstance(f, dict):
        return f
    if isinstance(f, (tuple, list)) and len(f) == 2:
        name, data = f
        data = data.encode("utf-8") if isinstance(data, str) else bytes(data)
    else:
        name = os.path.basename(os.fspath(f))
        with open(f, "rb") as fh:
            data = fh.read()
    return {"name": str(name), "mime": mimetypes.guess_type(str(name))[0] or "application/octet-stream", "data": base64.b64encode(data).decode("ascii")}


def _entry(tree):
    """The run() or main() a script defines and never calls."""
    defined = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in ("run", "main")}
    for name in ("run", "main"):
        if name not in defined:
            continue
        used = any(isinstance(x, ast.Name) and x.id == name for n in tree.body if n is not defined[name] for x in ast.walk(n))
        if not used:
            return name
    return None


def _said(value):
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, indent=1, default=str)
    except Exception:
        return str(value)


def _trouble(e):
    """What went wrong, as Python says it, with only the script's own lines."""
    frames = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == FILE]
    where = "Traceback (most recent call last):\n" + "".join(traceback.format_list(frames)) if frames else ""
    return (where + "".join(traceback.format_exception_only(type(e), e))).strip()


def _clock(zone):
    """The script's date.today() is the day its schedule is set by, also on a machine that keeps UTC or has no time zone files."""
    if zone and os.environ.get("TZ") in (None, "", "UTC", ":UTC"):
        os.environ["TZ"] = zone if os.path.exists(f"/usr/share/zoneinfo/{zone}") else "IST-2IDT,M3.4.4/26,M10.5.0"
        time.tzset()


def run(**given):
    _clock(given.get("zone"))
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(line_buffering=True)
    script = given["script"]
    legs = Legs(given["base"], given["token"], given.get("job") or {})
    sys.modules["legs"] = legs
    lines = script.splitlines(True)
    linecache.cache[FILE] = (len(script), None, lines, FILE)
    # The script is the program: __name__ is "__main__", and what it pickles or defines lives there.
    main = types.ModuleType("__main__")
    main.__dict__.update({"__file__": FILE, "legs": legs, "os": os})
    was, sys.modules["__main__"] = sys.modules.get("__main__"), main
    try:
        tree = ast.parse(script, FILE)
        exec(compile(tree, FILE, "exec"), main.__dict__)
        result, name = None, _entry(tree)
        if name and callable(main.__dict__.get(name)):
            result = main.__dict__[name]()
            if inspect.iscoroutine(result):
                result = asyncio.run(result)
        return json.dumps({"ok": True, "result": _said(result)})
    except SystemExit as e:
        if e.code in (None, 0):
            return json.dumps({"ok": True, "result": ""})
        return json.dumps({"ok": False, "error": e.code if isinstance(e.code, str) else f"The script ended with exit code {e.code}."})
    except BaseException as e:
        return json.dumps({"ok": False, "error": _trouble(e)})
`;
