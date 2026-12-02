Answering your bare-LF question — checking the code to ground it.Leaving it is correct — a bare LF without trailing whitespace is not `obs-fold`, so `unfolding` must not touch it.

`obs-fold` as this change uses it is `CRLF` plus required trailing `SP`/`HTAB`, with an optional pre-break run, replaced with one space via `_OBSOLETE_FOLD_RE.sub(" ", value)` [[diff:src-urllib3-connection.py:80-88]]. The fast path only enters when the value contains `"\r\n"` [[diff:src-urllib3-connection.py:80-88]]. A bare `\n` with no following space/tab therefore fails both halves of the contract: no `CRLF`, and no continuation whitespace.

Normalizing it would change the contract from `unfolding` to sanitizing. That would join what should be treated as a malformed or injected value with no separator loss signal, and hide it from the header-name / strict-validation work this change explicitly defers [[desc:d-p4]]. The invariant here is only that no raw `CRLF` from `obs-fold` remains in `HTTPMessage` or `HTTPHeaderDict` [[diff:src-urllib3-connection.py:91-110]] — bare breaks stay visible so that layer can reject them.

### Follow-ups

- If `HTTPMessage` ever preserves `\n ` as a tolerant fold, should that widen `unfolding` or stay a rejection in strict validation?

```json
{"anchor": {"quote": "A value with a bare", "block": "card:decisions#b6"}}
```