### Why is the whitespace-before-colon case out of scope while folds are in scope?

This card asks why two things that both look like sloppy spacing are treated differently: a value split across lines by `obs-fold` is fixed here, while whitespace before the colon in a name is left alone.

First, what the four names mean, because the split only makes sense once the two jobs are kept apart.

`HTTPMessage` means The parser mapping that holds response headers as first read from the socket. It is the first holder of the fields. Python's `http.client` preserves obsolete folded response header lines in `HTTPMessage` values. [[desc:d-p1]]

`HTTPHeaderDict` means The headers view urllib3 builds from the parsed response for callers. It is the second holder. The code builds `HTTPHeaderDict` from `HTTPMessage` in `getresponse`. [[diff:src-urllib3-connection.py:647-651]]

`obs-fold` means A header value split across lines by a line break followed by spaces or a tab. In the socket test it is CRLF plus required trailing spaces or tabs, with an optional run of spaces and tabs before the break. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] [[diff:src-urllib3-connection.py:80-88]]

`unfolding` means Replacing each folded line break and its surrounding whitespace with one space. This change does only `unfolding`, and it does it to values only, never to names. Each `obs-fold` matched by `_OBSOLETE_FOLD_RE` is substituted with `" "` via `.sub(" ", value)`. [[diff:src-urllib3-connection.py:80-88]]

The scope boundary is explicit: the change explicitly leaves whitespace-before-colon and header-name validation to separate work. [[desc:d-p4]]

`obs-fold` is in scope because it leaves a live bug in values.

Step one of that bug is that `HTTPMessage` keeps the break verbatim, so the stored string still contains a raw CRLF. [[desc:d-p1]] That is why the fix needs `unfolding`.

Step two is that the raw break then sits in both holders. `HTTPMessage` holds it first, and `HTTPHeaderDict` is built from `HTTPMessage` in `getresponse`, so without intervention both would carry it. [[diff:src-urllib3-connection.py:647-651]] Cookie consumers such as Requests can read either copy, and the description notes the code keeps `HTTPMessage` in sync for downstream consumers such as cookie jars while preserving identity and ordering. [[desc:d-p2]] [[diff:src-urllib3-connection.py:102-108]]

Step three is the consequence: a cookie consumer reading either `HTTPMessage` or `HTTPHeaderDict` could re-emit the raw CRLF on a later request instead of seeing one value produced by `unfolding`. [[desc:d-p2]]

So the fix replaces each `obs-fold` with a single space before urllib3 or downstream consumers interpret the value, applied once at response build time and handed to both holders so neither keeps raw CRLF. [[desc:d-p1]] [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]]

Whitespace before the colon is a different contract. It asks whether a field like `Foo : bar` should be accepted or rejected at all, not how to clean an already-accepted value.

The loop over pairs from `HTTPMessage` is written to keep each name unchanged while replacing only values that contain `obs-fold`, then rebuilds both `HTTPMessage` and `HTTPHeaderDict` from the same list produced by `unfolding`. [[diff:src-urllib3-connection.py:91-110]] So a name with whitespace before the colon slips through by design, while a value with `obs-fold` still undergoes `unfolding`. [[desc:d-p4]] [[diff:src-urllib3-connection.py:91-110]]

Walk through what happens in order, using the socket case with real values:

1. Bytes arrive for `Set-Cookie: ___utmvbtouVBFmB=gZg` followed by CRLF plus four spaces plus `XbNOjalT: Lte; path=/; Max-Age=900`. [[diff:test-with_dummyserver-test_socketlevel.py:99-103]]
2. `HTTPMessage` has already decided this is one value containing `obs-fold`, not two fields, before `unfolding` runs in `getresponse`. That decision is made by the parser before the code here ever sees the list. [[diff:test-with_dummyserver-test_socketlevel.py:99-103]] [[diff:src-urllib3-connection.py:647-651]]
3. `unfolding` matches that CRLF plus surrounding spaces and tabs with `_OBSOLETE_FOLD_RE` and substitutes one space via `.sub(" ", value)`, giving one separator per `obs-fold`. [[diff:src-urllib3-connection.py:80-88]]
4. The delete-and-reinsert loop deletes every field from that same `HTTPMessage` and then re-adds the pairs in the list produced by `unfolding` in order, preserving identity while syncing `HTTPMessage` with `HTTPHeaderDict`. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:102-108]] That sequence is what lets the two holders agree on names, order, and duplicates. [[desc:d-p2]] [[diff:test-test_connection.py:226-249]]
5. Both holders now agree on `___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900` for that `Set-Cookie`, with no raw CRLF left in any value in `HTTPHeaderDict` and with matching values in `HTTPMessage`. [[diff:test-with_dummyserver-test_socketlevel.py:124-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]] [[diff:test-with_dummyserver-test_socketlevel.py:135-137]]

::: example
wire: `Set-Cookie: ___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900` [[diff:test-with_dummyserver-test_socketlevel.py:99-103]]
`HTTPMessage` before `unfolding`: `"___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900"` [[diff:test-with_dummyserver-test_socketlevel.py:99-103]]
after `unfolding`: `"___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900"` in both `HTTPMessage` and `HTTPHeaderDict` [[diff:test-with_dummyserver-test_socketlevel.py:124-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]
wire: `Foo : bar` -> kept as name `"Foo "` with value `"bar"` in both holders, not rejected, because names are never rewritten by `unfolding` [[diff:src-urllib3-connection.py:91-110]] [[desc:d-p4]]
Shows `unfolding` turning `obs-fold` into one space so both holders agree, while a name with whitespace before the colon is preserved as-is because names are never rewritten. [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:91-110]]
:::

The inferred reason for keeping the two jobs apart is to avoid mixing sanitization with acceptance policy. The alternative that is real for this code would have been to reject or re-split such names in the same step that does `unfolding`. If the code did that, this fix would change which fields are accepted at the same time as it cleans values, and `unfolding` first collapses the spacing a later strict check would need to judge. The reason for the split is inferred, not stated.

That loss matters concretely. A later name check that looks only at `HTTPMessage` or at `HTTPHeaderDict` after `unfolding` therefore sees a single `Set-Cookie` value containing a colon, not two fields, so it cannot recover whether the second line should have been its own field. [[diff:test-with_dummyserver-test_socketlevel.py:99-103]] [[diff:test-with_dummyserver-test_socketlevel.py:124-127]]

The cost of the split is that after `unfolding` every value can be shown to contain no raw carriage return or line feed while names remain unchecked. The socket check enforces the value half by asserting no value in `HTTPHeaderDict` contains either character. [[diff:test-with_dummyserver-test_socketlevel.py:135-137]] That value-only promise is exactly what the changelog fragment announces as a bug fix for folded values such as `Set-Cookie`. [[diff:changelog-1362.bugfix.rst:1-3]]

That is why the deferred validation must decide on raw bytes or on names in `HTTPMessage` whether whitespace before the colon or a colon inside `obs-fold` continuation should be rejected, and why running it after `unfolding` risks losing the original spacing that distinguished the two cases.

- If strict name validation later rejects `Foo : bar`, should it run on raw bytes before `unfolding` so the original spacing is still visible?

```json
{"slower": {"cardId": "ann_ea39c33a0aca"}}
```