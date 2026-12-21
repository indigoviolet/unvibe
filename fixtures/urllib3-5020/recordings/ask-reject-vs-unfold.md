Grounding your fold-vs-reject question in the review context.I have the decision context — now pulling the exact code to answer.Not in this path — `unfolding` is the compatibility-preserving fix, rejection would be a different acceptance policy.

The chosen contract is that after `getresponse` neither `HTTPMessage` nor `HTTPHeaderDict` keeps raw CRLF from `obs-fold`, and both agree [[diff:src-urllib3-connection.py:91-110]]. Cleaning only `HTTPHeaderDict` would break that: a cookie consumer reading `HTTPMessage` directly would still see and re-emit the break, which is why the code deletes every field and re-adds the unfolded list to keep identity and ordering [[diff:src-urllib3-connection.py:102-108]].

Rejection would be stricter against misreading — e.g. the socket case where `CRLF` + four spaces makes `XbNOjalT: Lte...` look like a new field but `HTTPMessage` already stored it as one `Set-Cookie` value [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] — and `unfolding` turns it into one space-separated value `gZg XbNOjalT` [[diff:test-with_dummyserver-test_socketlevel.py:124-127]]. But `HTTPMessage` decided continuation vs new field before `unfolding` runs, so rejecting at this point cannot recover that distinction, and the change explicitly defers name/acceptance validation to separate work [[desc:d-p4]]. The inferred reason: replace-per-RFC keeps old servers working and avoids joining tokens with no separator, at the cost of accepting a value strict validation might later want to reject.

### Follow-ups

- If strict validation later rejects `Foo : bar`, should it run on raw bytes before `unfolding` so the original spacing is still visible?

```json
{"anchor": {"quote": "An alternative is to normalize only the HTTPHeaderDict", "block": "card:decisions#b2"}}
```