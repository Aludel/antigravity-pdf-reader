"""Edition-scoped graph edges and reversible edits inside the graph transaction."""

from collections import OrderedDict, deque
import secrets
import time

from pdf_db import PdfError

RELATIONS = frozenset({"requires", "applies", "related", "contrasts"})
SYMMETRIC = frozenset({"related", "contrasts"})
MUTATIONS = frozenset({"link", "unlink", "replace_link", "undo_link"})
_undo = OrderedDict()
_UNDO_SECONDS = 900
_UNDO_LIMIT = 48


def key(src, dst, relation):
    if relation in SYMMETRIC and src > dst:
        src, dst = dst, src
    return src, dst, relation


def _combined_reasons(values):
    return "\n".join(dict.fromkeys(r for r in values if r))


def read_links(conn, scope):
    """Expose one edge per symmetric pair, retaining the reasons on legacy mirror rows."""
    grouped = {}
    for row in conn.execute("""SELECT source,target,relation,weight,reason
        FROM knowledge_links WHERE doc_id=? AND fp=? ORDER BY rowid""", scope):
        k = key(row["source"], row["target"], row["relation"])
        edge, reasons = grouped.setdefault(k, (dict(source=k[0], target=k[1],
            relation=k[2], weight=row["weight"], reason=""), []))
        reasons.append(row["reason"])
        edge["weight"] = max(edge["weight"], row["weight"])
    for edge, reasons in grouped.values():
        edge["reason"] = _combined_reasons(reasons)
    return [edge for edge, _ in grouped.values()]


def _raw(conn, scope, k):
    src, dst, relation = k
    return [tuple(r) for r in conn.execute("""
        SELECT source,target,relation,weight,reason FROM knowledge_links
        WHERE doc_id=? AND fp=? AND relation=? AND
            ((source=? AND target=?) OR (? AND source=? AND target=?))
        ORDER BY rowid
        """, (*scope, relation, src, dst, int(relation in SYMMETRIC), dst, src))]


def _delete(conn, scope, raw):
    conn.executemany("""DELETE FROM knowledge_links
        WHERE doc_id=? AND fp=? AND source=? AND target=? AND relation=?""",
        [(*scope, *row[:3]) for row in raw])


def _insert(conn, scope, row):
    conn.execute("""INSERT INTO knowledge_links(doc_id,fp,source,target,relation,weight,reason)
        VALUES (?,?,?,?,?,?,?)""", (*scope, *row))


def _walk(conn, scope, src, dst):
    """Return a prerequisite path SRC..DST, if one already exists."""
    edges = conn.execute("""SELECT source,target FROM knowledge_links
        WHERE doc_id=? AND fp=? AND relation='requires'""", scope)
    next_ids = {}
    for a, b in edges:
        next_ids.setdefault(a, []).append(b)
    queue = deque([src])
    parents = {src: None}
    while queue:
        at = queue.popleft()
        if at == dst:
            path = []
            while at is not None:
                path.append(at)
                at = parents[at]
            return path[::-1]
        for target in next_ids.get(at, []):
            if target not in parents:
                parents[target] = at
                queue.append(target)
    return []


def makes_cycle(conn, scope, k):
    return k[2] == "requires" and bool(_walk(conn, scope, k[1], k[0]))


def _check_cycle(conn, scope, k):
    if k[2] != "requires":
        return
    path = _walk(conn, scope, k[1], k[0])
    if path:
        names = dict(conn.execute("SELECT id,name FROM knowledge_nodes WHERE doc_id=? AND fp=?", scope))
        display = " → ".join(names[n] for n in [k[0], *path][:12])
        raise PdfError(f"Prerequisite cycle: {display}. Choose another direction or relation.")


def _checked_key(conn, scope, data):
    if not isinstance(data, dict):
        raise PdfError("Invalid relationship")
    src, dst, relation = (data.get(field) for field in ("source", "target", "relation"))
    if (not all(isinstance(v, str) and v and len(v) <= 64 for v in (src, dst, relation))
            or src == dst or relation not in RELATIONS):
        raise PdfError("Invalid relation")
    count = conn.execute("""SELECT count(*) FROM knowledge_nodes
        WHERE doc_id=? AND fp=? AND id IN (?,?)""", (*scope, src, dst)).fetchone()[0]
    if count != 2:
        raise PdfError("Unknown concept in this book")
    return key(src, dst, relation)


def edit(conn, scope, data, revision=0):
    """Apply one explicit edge operation, returning the raw prior rows for undo."""
    op = data["op"]
    if op == "undo_link":
        proof = _undo.get(data.get("token")) if isinstance(data.get("token"), str) else None
        if not proof or proof[0] != scope or proof[1] != revision or proof[2] <= time.monotonic():
            raise PdfError("Cannot undo: the connection expired or the map changed. Refresh it.")
        for k, previous in proof[4].items():
            _delete(conn, scope, _raw(conn, scope, k))
            for row in previous:
                _insert(conn, scope, row)
        return proof[3], {}

    k = _checked_key(conn, scope, data)
    dest_rows = _raw(conn, scope, k)
    before = {k: dest_rows}
    selected = data["source"]
    if op == "unlink":
        _delete(conn, scope, dest_rows)
        return selected, before if dest_rows else {}

    origin_rows = dest_rows
    if op == "replace_link":
        origin = _checked_key(conn, scope, data.get("original"))
        origin_rows = _raw(conn, scope, origin)
        if not origin_rows:
            raise PdfError("Connection no longer exists. Refresh the map.")
        if origin != k and dest_rows:
            raise PdfError("That connection already exists. Edit it separately.")
        before[origin] = origin_rows

    weight = data.get("weight")
    if type(weight) is not int or not 1 <= weight <= 3:
        raise PdfError("Choose a strength between 1 and 3")
    reason = data.get("reason", "")
    if not isinstance(reason, str) or len(reason) > 1600:
        raise PdfError("Connection reason is too long")
    reason = reason.strip()
    if op == "link" and k[2] in SYMMETRIC:
        reason = _combined_reasons([*(row[4] for row in origin_rows), reason])
    if len(reason) > 3200:
        raise PdfError("Edit the existing connection to shorten its notes first.")

    # Exclude the edited edge from the cycle check; both operations roll back on error.
    _delete(conn, scope, origin_rows)
    _check_cycle(conn, scope, k)
    _insert(conn, scope, (*k, weight, reason))
    return selected, before


def add_new(conn, scope, edges):
    """Suggestions only add missing edges. Never change any saved manual edge."""
    before = {}
    for edge in edges:
        k = _checked_key(conn, scope, edge)
        if _raw(conn, scope, k):
            continue
        _check_cycle(conn, scope, k)
        _insert(conn, scope, (*k, edge["weight"], edge["reason"]))
        before[k] = []
    return before


def remember(scope, revision, selected, before):
    # Undo is intentionally short-lived and tied to the revision which just committed.
    now = time.monotonic()
    while _undo and (len(_undo) >= _UNDO_LIMIT or next(iter(_undo.values()))[2] <= now):
        _undo.popitem(last=False)
    token = secrets.token_hex(20)
    _undo[token] = (scope, revision, now + _UNDO_SECONDS, selected, before)
    return token
