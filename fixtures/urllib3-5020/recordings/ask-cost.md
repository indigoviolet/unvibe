Explaining the full rewrite cost — pulling the exact code to check linearity.No — it is quadratic in header count, not linear.

It only runs when `unfolding` changed at least one value, to keep `HTTPMessage` in sync for downstream consumers such as cookie jars while preserving identity and ordering [[diff:src-urllib3-connection.py:91-110]]. When it runs it deletes every field from `HTTPMessage` and re-adds every pair from the same list [[diff:src-urllib3-connection.py:102-108]], so `HTTPMessage` and `HTTPHeaderDict` agree on names, order, and duplicates.

That is `n` deletes plus `n` inserts for `n` fields even if only one value contained `obs-fold`. Each `del message[name]` scans the `HTTPMessage` list, so the delete phase costs `O(n²)`, not `O(n)`. Correctness with duplicates also depends on each delete removing exactly one occurrence; the only duplicate coverage is two same-case `Set-Cookie` fields [[diff:test-test_connection.py:226-249]], with ~8 fields in the socket fixture [[diff:test-with_dummyserver-test_socketlevel.py:99-118]].

The alternative would be to replace only changed positions, avoiding work on untouched fields but needing explicit duplicate-name handling. The inferred reason for the full rebuild is simplicity of preserving order and duplicates.

### Follow-ups

- Hold a reference to `HTTPMessage` across `getresponse` on many fields with one `obs-fold`: do `HTTPMessage` and `HTTPHeaderDict` still agree without `KeyError`?
- What happens with case-variant duplicate names plus `obs-fold` — does the delete loop preserve all duplicates?

```json
{"anchor": {"quote": "delete-and-re-add pass over all headers", "block": "card:decisions#b2"}}
```