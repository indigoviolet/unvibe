`HTTPHeaderDict` is what urllib3 builds from the parsed response for callers to read.

In the `getresponse` path, the code first runs `unfolding` over `HTTPMessage` to get a cleaned name-value list, then builds `HTTPHeaderDict` from that list:

```python
header_items = _normalize_header_values(httplib_response.msg)
headers = HTTPHeaderDict(header_items)
```
[[diff:src-urllib3-connection.py:647-651]]

That construction keeps `HTTPHeaderDict` and `HTTPMessage` synchronized [[desc:d-p2]]. `HTTPMessage` is the parser mapping that holds response headers as first read from the socket; `HTTPHeaderDict` is derived from it, but downstream cookie consumers can read either copy.

`obs-fold` is a header value split across lines by a line break followed by spaces or a tab. `unfolding` is replacing each folded line break and its surrounding whitespace with one space. The `unfolding` scan substitutes one space for the whole run [[diff:src-urllib3-connection.py:80-88]], and the `HTTPMessage` rewrite preserves names, ordering, duplicate fields, and parser state [[diff:src-urllib3-connection.py:91-110]].

Why `HTTPHeaderDict` matters here is that it is only one of two holders of the same header fields. Python's `http.client` parser preserves `obs-fold` verbatim inside `HTTPMessage` [[desc:d-p1]], so without extra work both `HTTPMessage` and the `HTTPHeaderDict` built from it would still contain a raw CRLF.

The decision in this change is to do `unfolding` once in the connection layer just before `HTTPHeaderDict` is built, and to rewrite `HTTPMessage` in place to match, rather than putting the logic inside `HTTPHeaderDict` itself or in each consumer [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]. The reason for centralizing there is inferred, not stated: every response flowing through that `getresponse` path is then handled once, but any code that reads `HTTPMessage` through a different path would not be covered.

The alternative that was not chosen would be to build a cleaned `HTTPHeaderDict` while leaving `HTTPMessage` untouched. That would leave raw CRLF in `HTTPMessage`, so a cookie consumer such as Requests reading `HTTPMessage` directly could re-emit the raw line break on a later request instead of seeing one unfolded value [[desc:d-p2]]. The chosen rebuild deletes every field from `HTTPMessage` and re-inserts the cleaned pairs in order, preserving identity while synchronizing contents with `HTTPHeaderDict`, at the cost of touching every field when any one field contains `obs-fold`.

The invariant after the step is that no value in either `HTTPHeaderDict` or `HTTPMessage` contains a raw carriage return or line feed introduced by `obs-fold`, and the two agree on each name-value pair including duplicates and order. The socket test enforces agreement on `Set-Cookie` pairs and checks that `HTTPMessage` observed through the stored response matches `HTTPHeaderDict` [[diff:test-with_dummyserver-test_socketlevel.py:124-146]], and the unit test enforces agreement on order, duplicates, payload, policy, and defects [[diff:test-test_connection.py:236-249]].

```d2
direction: right
msg_dirty: "HTTPMessage\nwith obs-fold" {
  link: "diff:src-urllib3-connection.py:91-110"
}
unfold: "unfolding" {
  link: "diff:src-urllib3-connection.py:80-88"
}
dict_clean: "HTTPHeaderDict\nno raw CRLF" {
  link: "diff:src-urllib3-connection.py:647-651"
}
msg_dirty -> unfold -> dict_clean
msg_dirty.class: [bad]
dict_clean.class: [ok]
```

Concrete trace from the socket test:

- Wire bytes: `Set-Cookie: ___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900` [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]
- `HTTPMessage` initially stores one value containing the embedded break plus surrounding spaces.
- `unfolding` replaces that whole break-and-whitespace run with a single space.
- Both `HTTPHeaderDict` and `HTTPMessage` then expose `___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900` [[diff:test-with_dummyserver-test_socketlevel.py:124-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]
- The general rule is one space per `obs-fold`, no matter how many spaces or tabs surrounded the break [[diff:test-test_connection.py:214-224]].

### Follow-ups

- Send `Set-Cookie: a=1\r\n two` through a live socket and compare `HTTPHeaderDict` against `HTTPMessage`: do both show `a=1 two` with no `\r` or `\n`, and what would it prove if only `HTTPHeaderDict` did?
- After `unfolding` rewrites `HTTPMessage` by delete and re-insert, does `.items()` on that same `HTTPMessage` object still return duplicate `Set-Cookie` entries in original order — how would you check with three duplicates in mixed case?
- If a response reaches a caller without passing through the `getresponse` `unfolding` step, what does `HTTPHeaderDict` contain for an `obs-fold` value, and where would you add an assertion to catch it?

```json
{"title": "HTTPHeaderDict"}
```