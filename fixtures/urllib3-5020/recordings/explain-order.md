Explaining that re-insertion order — pulling the card context to ground it.That lookup was too narrow — fetching the code to explain the ordering directly.It re-adds the cleaned list sequentially after clearing `HTTPMessage`, so the same object keeps its identity but now holds the result of `unfolding`. [[diff:src-urllib3-connection.py:91-110]]

That sequence is what lets the two holders agree: `getresponse` builds `HTTPHeaderDict` from that same list, while `HTTPMessage` is rewritten in place for downstream cookie consumers such as cookie jars. [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]]

Keeping the original sequence preserves names, ordering and duplicate fields — the alternative of patching only changed positions would need special handling for duplicates. The cost is touching every field when any one value contained `obs-fold`. The preservation test locks in order, duplicates, payload, policy and defects across that rewrite. [[diff:test-test_connection.py:226-249]]

### Follow-ups
- Hold a reference to `HTTPMessage` across a response with duplicate `Set-Cookie` containing `obs-fold`: do `HTTPMessage` and `HTTPHeaderDict` agree on every pair after `unfolding`?

```json
{"anchor": {"quote": "appending in order", "block": "card:decisions#b6"}}
```