Pulling the duplicate-ordering code and tests to check if one case is enough.That lookup missed — I'll gather the implementation and test evidence directly.No — it shows the rebuild preserves order for that shape, but it is the only same-case interleaving checked.

The implementation deletes every field from `HTTPMessage` and re-adds the unfolded list in order when any value changed [[diff:src-urllib3-connection.py:91-110]]. That delete-all plus re-add is what has to preserve names, order and duplicates while keeping `HTTPMessage` and `HTTPHeaderDict` in agreement for cookie consumers.

The unit test pins that path for one shape: `X-First`, folded `Set-Cookie`, `X-Second`, plain `Set-Cookie`, then checks the returned list, `HTTPMessage.items()`, `get_all("Set-Cookie")`, payload, policy and defects identity [[diff:test-test_connection.py:226-249]]. If `del message[name]` removed all matches instead of one, the second `del Set-Cookie` would fail, so the test does lock single-delete semantics on the tested Python.

What it does not cover:

* case-variant duplicates — no `Set-Cookie` vs `set-cookie` case;
* both duplicates containing `obs-fold`, or the second duplicate folded;
* many-header behaviour — each `del` scans, so `n` headers pays `O(n²)` deletes.

The socket test adds a second duplicate check through the real parser, with a folded first `Set-Cookie` and agreement required in both `HTTPHeaderDict` and `HTTPMessage` [[diff:test-with_dummyserver-test_socketlevel.py:99-103]] [[diff:test-with_dummyserver-test_socketlevel.py:124-146]]. Trust the ordering for the common interleaved same-case case; add a case-variant and both-folded unit case plus a many-header regression to close the gap.

### Follow-ups

* Hold `HTTPMessage` across `unfolding` with case-variant duplicate `Set-Cookie` where both contain `obs-fold`: do `HTTPMessage` and `HTTPHeaderDict` keep order and duplicates?
* Drive that same response with 500 ordinary fields plus one fold: does time stay linear and do `HTTPMessage` and `HTTPHeaderDict` still agree?

```json
{"anchor": {"quote": "interleaved duplicates", "block": "card:decisions#b6"}}
```