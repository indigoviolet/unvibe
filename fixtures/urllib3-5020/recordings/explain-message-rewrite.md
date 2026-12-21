Explaining that header rebuild — pulling the exact code to ground it.That lookup missed — I'll fetch the implementation hunks directly.It means `HTTPMessage` itself is kept, but its contents are replaced: when `unfolding` changes at least one value, the code deletes every field from that same `HTTPMessage` and then re-adds the unfolded list in order [[diff:src-urllib3-connection.py:91-110]].

That is for the sync contract — `HTTPMessage` and `HTTPHeaderDict` must agree with no raw `obs-fold` left in either. `HTTPHeaderDict` is built from the returned list [[diff:src-urllib3-connection.py:647-651]], so without the rewrite a cookie consumer reading `HTTPMessage` directly would still see raw CRLF. The comment states the intent as keeping the original `HTTPMessage` in sync for downstream consumers such as cookie jars while preserving its identity and ordering [[diff:src-urllib3-connection.py:102-108]].

The rebuild only runs if `headers_changed`, so responses with no `obs-fold` keep `HTTPMessage` untouched [[diff:src-urllib3-connection.py:91-110]]. The inferred trade-off: deleting and re-adding everything is simpler than patching only changed indices when duplicate names exist, at the cost of touching every field when one field contained `obs-fold`.

### Follow-ups
- Hold a reference to `HTTPMessage` across `getresponse` on a response with duplicate `Set-Cookie` containing `obs-fold`: is identity preserved and do `HTTPMessage` and `HTTPHeaderDict` agree on order and duplicates?

```json
{"anchor": {"quote": "deletes and re-adds all headers on the same message object", "block": "card:central#b2"}}
```