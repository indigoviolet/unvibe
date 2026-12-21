Pulling the scope note and fold fix to explain the split.That scope split is confirmed — now grounding the value-only fix in the code.Folds are in scope because they leave a live bug in values: `HTTPMessage` keeps the break verbatim, so both it and `HTTPHeaderDict` carry raw CRLF that cookie consumers can re-emit [[desc:d-p1]] [[diff:src-urllib3-connection.py:647-651]]. The fix is value-only `unfolding` to one space, applied once at response build time [[diff:src-urllib3-connection.py:80-88]].

Whitespace before the colon is a different contract — whether a field like `Foo : bar` should be accepted or rejected — not how to clean an accepted value. The change explicitly defers that name-validation scope [[desc:d-p4]], and the loop is written to keep names unchanged while only replacing values [[diff:src-urllib3-connection.py:91-110]].

The inferred reason for the split is to avoid mixing sanitization with acceptance policy: unfolding first collapses the spacing a later strict check would need to judge, and rejecting in the same step would change which fields are accepted while this fix only promises no raw CRLF in values such as `Set-Cookie`.

### Follow-ups

- If strict name validation later rejects `Foo : bar`, should it run on raw bytes before `unfolding` so the original spacing is still visible?

```json
{"anchor": {"quote": "whitespace-before-colon scope in #1362 is deliberately left out", "block": "card:problem#b4"}}
```