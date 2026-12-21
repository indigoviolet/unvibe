Explaining the ordered rebuild — pulling the code to ground it.Got the rebuild logic — now checking the duplicate-ordering test.Because the rewrite clears the same `HTTPMessage` and must reconstruct it to match the cleaned list that also builds `HTTPHeaderDict`.

When `unfolding` changes a value, the code deletes every field then re-adds every `(name, value)` pair sequentially [[diff:src-urllib3-connection.py:91-110]]. That sequential re-add is what preserves identity while restoring names, ordering, and duplicate fields, so `HTTPMessage` and `HTTPHeaderDict` agree for downstream cookie consumers such as cookie jars [[diff:src-urllib3-connection.py:102-108]].

If appends were out of order, `message.items()` would diverge from the returned list. The single interleaved-duplicate check locks this in — `X-First`, folded `Set-Cookie`, `X-Second`, plain `Set-Cookie` must come back in that order with duplicates intact [[diff:test-test_connection.py:226-249]].

### Follow-ups

- Hold `HTTPMessage` with case-variant duplicates where both contain `obs-fold`: do `HTTPMessage` and `HTTPHeaderDict` still keep order after `unfolding`?

```json
{"anchor": {"block": "card:decisions#b6", "quote": "Only one unit test, with interleaved duplicates, checks this"}}
```