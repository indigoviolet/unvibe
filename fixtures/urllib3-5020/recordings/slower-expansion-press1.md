Slowing that scope card down — unpacking why folds are in and header-name checks are out.The first lookup missed — trying a wider search for that card.### Why is the whitespace-before-colon case out of scope while folds are in scope?

First, what the four names mean, because the split only makes sense once the two jobs are kept apart. `HTTPMessage` is the parser mapping that holds response headers as first read from the socket. `HTTPHeaderDict` is the headers view urllib3 builds from the parsed response for callers. The two are linked in `getresponse`, where `HTTPHeaderDict` is built from `HTTPMessage`, but `HTTPMessage` stays reachable for other readers. [[diff:src-urllib3-connection.py:647-651]]

`obs-fold` is a header value split across lines by a line break followed by spaces or a tab. `unfolding` is replacing each folded line break and its surrounding whitespace with one space. This change does only `unfolding`, and it does it to values only, never to names. The change explicitly leaves whitespace-before-colon and header-name validation to separate work. [[desc:d-p4]] [[diff:src-urllib3-connection.py:80-88]]

`obs-fold` is in scope because it leaves a live bug in values. Python's `http.client` preserves obsolete folded response header lines in `HTTPMessage` values, so the stored string still contains a raw CRLF. [[desc:d-p1]] [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] That raw break then sits in both holders: the code builds `HTTPHeaderDict` from `HTTPMessage` in `getresponse`, and cookie consumers such as Requests can read either copy and re-emit the raw CRLF on a later request. [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]] The fix replaces each `obs-fold` with a single space before urllib3 or downstream consumers interpret the value, applied once at response build time and handed to both holders. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:647-651]]

Whitespace before the colon is a different contract. It asks whether a field like `Foo : bar` should be accepted or rejected at all, not how to clean an already-accepted value. The loop over pairs from `HTTPMessage` is written to keep each name unchanged while replacing only values that contain `obs-fold`, then rebuilds both `HTTPMessage` and `HTTPHeaderDict` from the same list. [[diff:src-urllib3-connection.py:91-110]] So a name with whitespace before the colon slips through by design, while a value with `obs-fold` is still unfolded. [[desc:d-p4]] [[diff:src-urllib3-connection.py:91-110]]

Walk through what happens in order, using the socket case:

1. Bytes arrive for `Set-Cookie: ___utmvbtouVBFmB=gZg` followed by CRLF plus four spaces plus `XbNOjalT: Lte; path=/; Max-Age=900`. `HTTPMessage` has already decided this is one value containing `obs-fold`, not two fields, before `unfolding` runs. [[diff:test-with_dummyserver-test_socketlevel.py:99-103]]
2. `unfolding` matches that CRLF plus surrounding spaces/tabs with `_OBSOLETE_FOLD_RE` and substitutes one space via `.sub(" ", value)`. [[diff:src-urllib3-connection.py:80-88]]
3. The delete-and-reinsert loop preserves names, order, and duplicates while syncing `HTTPMessage` with `HTTPHeaderDict` from that same cleaned list. [[diff:src-urllib3-connection.py:91-110]]
4. Both holders now agree on `___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900` for that `Set-Cookie`, with no raw CRLF left in any value. [[diff:test-with_dummyserver-test_socketlevel.py:124-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]] [[diff:test-with_dummyserver-test_socketlevel.py:135-137]]

::: example
```http
wire: Set-Cookie: ___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900
HTTPMessage before: "___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900"
after unfolding: "___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900" in both HTTPMessage and HTTPHeaderDict
wire: Foo : bar -> kept as name "Foo " with value "bar" in both holders, not rejected
```
Shows `unfolding` turning `obs-fold` into one space so both holders agree, while a name with whitespace before the colon is preserved as-is because names are never rewritten. [[diff:test-with_dummyserver-test_socketlevel.py:99-103]] [[diff:test-with_dummyserver-test_socketlevel.py:124-127]] [[diff:src-urllib3-connection.py:91-110]]
:::

The inferred reason for keeping the two jobs apart is to avoid mixing sanitization with acceptance policy. The alternative that is real for this code would have been to reject or re-split such names in the same step that does `unfolding`. If the code did that, this fix would change which fields are accepted at the same time as it cleans values, and `unfolding` first collapses the spacing a later strict check would need to judge. A later name check that looks only at `HTTPMessage` or at `HTTPHeaderDict` after `unfolding` therefore sees a single `Set-Cookie` value containing a colon, not two fields, so it cannot recover whether the second line should have been its own field. [[diff:test-with_dummyserver-test_socketlevel.py:99-103]] [[diff:test-with_dummyserver-test_socketlevel.py:124-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]] The cost of the split is that after `unfolding` every value can be shown to contain no raw carriage return or line feed while names remain unchecked, which is exactly what the changelog fragment promises as a bug fix for folded values such as `Set-Cookie`. [[diff:changelog-1362.bugfix.rst:1-3]] [[diff:test-with_dummyserver-test_socketlevel.py:135-137]] That is why the deferred validation must decide on raw bytes or on names in `HTTPMessage` whether whitespace before the colon or a colon inside `obs-fold` continuation should be rejected, and why running it after `unfolding` risks losing the original spacing that distinguished the two cases. The reason for the split is inferred, not stated. [[desc:d-p4]] [[diff:src-urllib3-connection.py:91-110]]

```json
{"slower": {"cardId": "ann:ann_ea39c33a0aca"}}
```