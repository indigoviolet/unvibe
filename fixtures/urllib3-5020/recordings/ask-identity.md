Same object or a copy — checking the rewrite to answer.It is the identical `HTTPMessage`, mutated in place — not a copy.

When any value needs `unfolding`, the helper deletes every field from that `HTTPMessage` and re-adds the cleaned pairs in order, explicitly to preserve identity while keeping ordering, then returns that same list to build the `HTTPHeaderDict` so both holders agree. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

That is what lets code already holding `HTTPMessage` — e.g. cookie jars reading `r._original_response.msg`, which is the same object as `r._original_response.headers` — observe the unfolded values without consulting `HTTPHeaderDict`. [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]

### Follow-ups

- Hold a reference to `HTTPMessage` across `getresponse` on a folded response: do `HTTPMessage` and `HTTPHeaderDict` agree on every pair?

```json
{"anchor": {"quote": "the same message object", "block": "card:central#b2"}}
```