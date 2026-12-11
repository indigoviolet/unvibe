# HTTPMessage

`HTTPMessage` is the parser mapping that holds response headers as first read from the socket. Python's `http.client` parser reads the status line and header fields into `HTTPMessage`, and urllib3's connection then copies that `HTTPMessage` into `HTTPHeaderDict` before handing a response object to the caller [[desc:d-p1]].

In code, `HTTPMessage` appears as `message: http.client.HTTPMessage` taken from `httplib_response.msg` [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]. The response wrapper keeps that same object aliased as `r._original_response.headers is r._original_response.msg` [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]. `HTTPMessage` preserves `obs-fold` verbatim inside the stored value, so the stored string can still contain a raw carriage-return line-feed [[desc:d-p1]].

## Why `HTTPMessage` matters here

The change cleans each `obs-fold` once where the response is built, and hands the cleaned list to both holders so neither `HTTPMessage` nor `HTTPHeaderDict` keeps a raw line break [[desc:d-p1]] [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]].

That synchronization is the decision `HTTPMessage` explains. The alternative real for this code was to build a cleaned `HTTPHeaderDict` only and leave `HTTPMessage` untouched. The chosen path instead rewrites `HTTPMessage` in place when any value changes: delete every field from `HTTPMessage` and re-insert the cleaned pairs in order, preserving the identity of `HTTPMessage` while synchronizing its contents with `HTTPHeaderDict` [[diff:src-urllib3-connection.py:91-110]].

The stated reason is that downstream cookie consumers such as Requests read `HTTPMessage` directly rather than `HTTPHeaderDict`, and would otherwise re-emit the raw line break on a later request [[desc:d-p2]]. The reason for choosing full delete-and-re-insert over patching only changed entries in `HTTPMessage` is inferred: it keeps names, ordering, duplicate fields, payload, policy, and defects without needing separate duplicate-name handling, at the cost of touching every field when any one field contains `obs-fold` [[desc:d-p2]] [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:226-249]].

```d2
direction: right
bytes: Socket bytes
raw: HTTPMessage with obs-fold {
  link: "diff:src-urllib3-connection.py:647-651"
}
raw.class: [bad]
clean_msg: HTTPMessage after unfolding {
  link: "diff:src-urllib3-connection.py:91-110"
}
clean_msg.class: [ok]
clean_dict: HTTPHeaderDict after unfolding {
  link: "diff:src-urllib3-connection.py:647-651"
}
clean_dict.class: [ok]
bytes -> raw: parsed
raw -> clean_msg: unfolding
clean_msg -> clean_dict: synced copy
```

## Example

Response bytes carry:

```
Set-Cookie: ___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900\r\n
```

`HTTPMessage` stores the two physical lines as one value containing the embedded break plus surrounding spaces [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]. `unfolding` replaces that whole break-and-whitespace run with a single space [[diff:src-urllib3-connection.py:80-88]].

Trace:

1. Socket bytes -> `HTTPMessage`: `"___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900"`.
2. `unfolding` in `_normalize_header_values` -> `"___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900"`.
3. `HTTPMessage` rewritten in place and `HTTPHeaderDict` built from the same list, so `r.headers.getlist("set-cookie")` and `r._original_response.msg.get_all("set-cookie")` agree on `["___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900", "ordinary=1; Path=/"]` [[diff:test-with_dummyserver-test_socketlevel.py:124-146]].

The general rule is one space per `obs-fold`, no matter how many spaces or tabs surrounded the break [[diff:test-test_connection.py:214-224]].

### Follow-ups

- If `HTTPMessage` contains `obs-fold` with lone LF instead of CRLF, does `unfolding` leave raw newline in both `HTTPMessage` and `HTTPHeaderDict`, and what socket payload with `Set-Cookie: a=1\n two` would prove it?
- If code holds `HTTPMessage.items()` or `HTTPMessage.get_all("Set-Cookie")` before `unfolding` runs, does it observe the pre-`unfolding` values after the delete-and-re-insert, and what test holding that earlier reference would prove it?
- If `HTTPMessage` holds case-variant duplicates of the same field with `obs-fold` in one copy, does the delete-and-re-insert loop preserve count and order in both `HTTPMessage` and `HTTPHeaderDict`?

```json
{"title": "HTTPMessage"}
```