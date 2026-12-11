Explaining that cookie-consumer note — pulling the exact context.Found the decision thread — now gathering the code evidence.It means the rewrite of `HTTPMessage` is there because a second reader exists.

`getresponse` builds `HTTPHeaderDict` from `HTTPMessage` [[diff:src-urllib3-connection.py:647-651]], but some cookie code reads `HTTPMessage` directly. Cleaning only `HTTPHeaderDict` would leave the raw CRLF from `obs-fold` in `HTTPMessage`, so that reader would still see and re-emit it. The code states this explicitly:

> Keep the original message in sync for downstream consumers such as cookie jars [[diff:src-urllib3-connection.py:102-108]]

So `_normalize_header_values` does `unfolding` once, rewrites `HTTPMessage` in place by delete + re-add, then builds `HTTPHeaderDict` from the same cleaned list [[diff:src-urllib3-connection.py:91-110]]. That preserves the contract that the two holders agree and neither keeps a raw break.

The alternative — clean only `HTTPHeaderDict` — would be cheaper (no full delete/re-insert when one value folds) but would break cookie consumers reading `HTTPMessage`, e.g. Requests re-emitting the folded `Set-Cookie` on the next request.

```json
{"anchor": {"quote": "stated reason is cookie consumers", "block": "card:decisions#b2"}}
```