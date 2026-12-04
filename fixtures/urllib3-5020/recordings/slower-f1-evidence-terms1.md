### (untitled) [[card:f1-evidence]]

This card is a critic pass — in plain words, a second check that assumes the main fix works and then looks for inputs it still misses. [[diff:src-urllib3-connection.py:80-88]]

What was already confirmed is the pattern and the sync logic. The pattern finds one obs-fold and unfolding replaces it with one space, and the sync logic hands that same cleaned list to both HTTPMessage and HTTPHeaderDict so neither holder keeps a raw line break. [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

What is now stress-tested is what happens on duplicate handling and on bare breaks. The test vehicle is Set-Cookie — in plain words, Set-Cookie is the response header field that tells the client to store a cookie value, for example `a=1`, and that a cookie consumer later sends back on the next request. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] [[diff:test-with_dummyserver-test_socketlevel.py:124-137]]

That choice matters because Set-Cookie is where a missed break stays visible in both holders. If unfolding misses a break in Set-Cookie, both HTTPMessage and HTTPHeaderDict keep the raw break, and a cookie consumer reading either holder can re-emit it. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

In order, the gap for line breaks is this:

1. unfolding first checks whether the value contains `"\r\n"` at all, and returns early without running the pattern when it does not. [[diff:src-urllib3-connection.py:80-88]]
2. Only when that CRLF check passes does the pattern run, and the pattern itself can only match CRLF with required trailing whitespace. [[diff:src-urllib3-connection.py:80-88]]
3. A bare LF — in plain words, a bare LF is a line-feed character `\n` appearing alone without a carriage-return `\r` in front of it, unlike CRLF which is `\r\n` together — therefore never reaches substitution and is never matched. [[diff:src-urllib3-connection.py:80-88]]
4. The same holds for a lone `\r` alone inside the value. [[diff:src-urllib3-connection.py:80-88]]

The checks do not cover that case. The socket payload exercises only CRLF obs-fold in every space/tab combination around the break. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] The socket assertion that no value contains `\r` or `\n` is checked only on that CRLF-only payload, so it cannot catch a surviving bare LF. [[diff:test-with_dummyserver-test_socketlevel.py:135-137]] The unit table likewise covers only CRLF obs-fold and one tab-without-break passthrough. [[diff:test-test_connection.py:214-224]]

The unit table also pins adjacent folds — in plain words, adjacent folds are two obs-fold sequences placed back-to-back with no ordinary text between them, for example `one\r\n \r\n\tthree` where the first CRLF plus space is immediately followed by a second CRLF plus tab. [[diff:test-test_connection.py:214-224]] Unfolding replaces each obs-fold in adjacent folds with one space, so that value becomes `one  three` with two spaces, not zero and not one. [[diff:test-test_connection.py:214-224]] That shows the rule is one space per obs-fold, but only when the break is CRLF; adjacent folds built with bare LF are not exercised. [[diff:test-test_connection.py:214-224]] [[diff:src-urllib3-connection.py:80-88]]

[Example] Walk through the missed case in the order things happen. The wire carries `Set-Cookie: a=1` followed by a bare LF plus one space and then `two`, so the intended value is `a=1\n two`. HTTPMessage stores that bare LF verbatim inside the value because the parser preserved it. unfolding sees no `"\r\n"`, so the fast path returns the value unchanged. HTTPMessage is therefore not rewritten for this value, and HTTPHeaderDict is built from the unchanged value. Both HTTPMessage and HTTPHeaderDict then expose `a=1\n two` with a raw `\n` still inside, and the check `"\n" not in value` would fail if it were run on this payload. By contrast, `Set-Cookie: a=1\r\n two` with CRLF would go through unfolding to `a=1 two` with one space in both holders. [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

Why this has to be closed is that leaving bare LF untouched re-emits the exact bug this change claims to fix for CRLF, only with `\n` instead of `\r\n`. The reason is inferred, not stated: RFC 9112 permits recipients to recognize a single LF, and Python's parser is historically tolerant, so an LF-only obs-fold from a non-compliant or attacker-controlled origin could reach both holders. The real alternative for this code would be to widen the fast path and pattern to `\r\n|\n|\r` or to handle bare breaks explicitly, plus one test sending `Set-Cookie: a=1\n two` and asserting no `\n` in either holder. [[diff:src-urllib3-connection.py:80-88]]

{"slower": {"cardId": "f1-evidence"}}