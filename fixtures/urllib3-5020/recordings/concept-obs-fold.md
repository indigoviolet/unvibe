# obs-fold

## What obs-fold is here

As this change uses it, `obs-fold` is a header value split across lines by a line break followed by spaces or a tab.

Python's `http.client` preserves `obs-fold` in `HTTPMessage` values [[desc:d-p1]]. This change treats each RFC 9112 OWS CRLF RWS sequence as `obs-fold` for `unfolding` before `HTTPHeaderDict` or downstream consumers interpret the value [[desc:d-p1]].

In code, `obs-fold` is the pattern `_OBSOLETE_FOLD_RE` matches: an optional run of spaces and tabs before the break plus required spaces or tab after the break [[diff:src-urllib3-connection.py:80-88]]:

```python
_OBSOLETE_FOLD_RE = re.compile(r"(?:(?<![ \t])[ \t]+)?\r\n[ \t]+")
```

`unfolding` is replacing each folded line break and its surrounding whitespace with one space [[desc:d-p1]]. Values without `\r\n` take an early return and pass through untouched [[diff:src-urllib3-connection.py:80-88]]. The `HTTPMessage` rewrite only runs when at least one value actually changed [[diff:src-urllib3-connection.py:91-110]].

## Why obs-fold matters here

`HTTPMessage` preserves `obs-fold` verbatim, so the stored string still contains a raw carriage-return line-feed [[desc:d-p1]] [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]. That raw line break then leaked into visible behaviour: `obs-fold` in `Set-Cookie` stayed present in both `HTTPHeaderDict` and `HTTPMessage`, so a cookie consumer such as Requests could re-emit the raw line break on a later request instead of seeing one value produced by `unfolding` [[desc:d-p2]].

The central mechanism is `unfolding` once at the point where the response is built, and handing the resulting list to both `HTTPMessage` and `HTTPHeaderDict` so neither holder of the headers keeps a raw line break [[desc:d-p1]] [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]].

The change embodies three decisions about `obs-fold`:

Replacing each `obs-fold` with a single space follows the `unfolding` rule attributed to the current header standard, rather than deleting the break or keeping the surrounding whitespace verbatim [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]]. The inferred reason is that deletion would join two tokens with no separator while keeping the raw whitespace would preserve alignment spaces that were never part of the value.

Matching an optional run before the break only when that run does not start at the beginning of a whitespace run trades a harder-to-read pattern for linear-time behaviour on long values. That reason is stated in the code comment, which says starting the optional match at the beginning of a whitespace run avoids quadratic backtracking [[diff:src-urllib3-connection.py:80-88]].

Placing responsibility in the connection layer, called just before `HTTPHeaderDict` is built, means every response flowing through that `getresponse` path receives `unfolding` once. The reason is inferred from placement, not stated. Any code reading `HTTPMessage` through a different path would not be covered [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]].

When any value changes, the code deletes every field from `HTTPMessage` and re-inserts the result of `unfolding` in order, preserving the identity of `HTTPMessage` while synchronising its contents with `HTTPHeaderDict` [[desc:d-p2]] [[diff:src-urllib3-connection.py:91-110]]. An alternative that only replaced changed fields in place would avoid rebuilding untouched fields but would need to handle duplicate names and ordering explicitly. The chosen rebuild keeps names, ordering, duplicate fields, payload, policy, and defects, at the cost of touching every field when any one field contains `obs-fold` [[diff:test-test_connection.py:226-249]].

## Example

Response bytes carry:

```http
Set-Cookie: ___utmvbtouVBFmB=gZg
    XbNOjalT: Lte; path=/; Max-Age=900
```

`HTTPMessage` stores the two physical lines as one value containing the embedded break plus surrounding spaces [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]. `unfolding` replaces that whole break-and-whitespace run with a single space, so both `HTTPHeaderDict` and `HTTPMessage` expose:

```http
___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900
```

[[diff:test-with_dummyserver-test_socketlevel.py:99-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]

The general rule is one space per `obs-fold`, no matter how many spaces or tabs surrounded the break: `before \r\n after`, `before \r\n\tafter`, `before\t\r\n after`, and `before\t\r\n\tafter` all become `before after` through `unfolding`, while `one\t two` with no line break passes through unchanged [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:104-133]].

### Follow-ups

- If `HTTPMessage` preserves an LF-only `obs-fold` verbatim, does `unfolding` leave a raw `\n` in both `HTTPMessage` and `HTTPHeaderDict`? Try sending `Set-Cookie: a=1\n two` through a socket test and checking both holders for `\n`.
- Does the delete-and-reinsert of `HTTPMessage` preserve case-variant duplicates and ordering on every supported Python version? Try two `Set-Cookie` fields differing only in case plus a many-header response and compare `HTTPMessage` items with `HTTPHeaderDict` pairs.
- Does `unfolding` before validation mask a field that stricter header-name handling should reject? Try `obs-fold` combined with whitespace before the colon and decide whether the value should go through `unfolding` or be rejected.

```json
{"title": "obs-fold"}
```