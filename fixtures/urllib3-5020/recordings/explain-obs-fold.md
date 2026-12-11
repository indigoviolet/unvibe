It is the `obs-fold` continuation rule: an old server can split one field value across physical lines by ending a line with a break and starting the next line with spaces or a tab.

`HTTPMessage` keeps that split verbatim, so the stored value still contains a raw CRLF [[desc:d-p1]] — e.g. the socket test's continuation becoming one stored `Set-Cookie` value [[diff:test-with_dummyserver-test_socketlevel.py:99-118]].

That is why the fix needs `unfolding`: replacing each such break-plus-surrounding-whitespace run with one space [[diff:src-urllib3-connection.py:80-88]], applied once and handed to both `HTTPMessage` and `HTTPHeaderDict` so neither keeps the raw break [[diff:src-urllib3-connection.py:91-110]].

### Follow-ups
- What break-plus-whitespace combinations does the shipped pattern treat as one fold?

```json
{"anchor": {"quote": "a line break followed by whitespace", "block": "card:problem#b1"}}
```