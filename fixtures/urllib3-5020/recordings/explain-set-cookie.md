Explaining the folded cookie — pulling the problem card for detail.That lookup missed — trying a broader search for the context.It is a single cookie value spread over two physical lines by `obs-fold` — CRLF followed by spaces/tabs — which `HTTPMessage` preserves verbatim with the raw CRLF still inside the value. [[desc:d-p1]] [[diff:test-with_dummyserver-test_socketlevel.py:101-102]]

The example in the socket test stores `___utmvbtouVBFmB=gZg` plus CRLF plus four spaces plus `XbNOjalT: Lte...` as one value. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] Without `unfolding`, both `HTTPMessage` and `HTTPHeaderDict` keep that break, so a cookie consumer reading either copy can re-emit the raw CRLF on a later request. [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]]

That is why the fix does `unfolding` once at response build time — replacing each break-and-whitespace run with one space — and hands the cleaned list to both holders so neither keeps raw CRLF. [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:91-110]]

```json
{"anchor": {"quote": "a folded `Set-Cookie`", "block": "card:problem#b1"}}
```