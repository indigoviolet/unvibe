## The central idea

A response begins with Python’s parser, which stores the received header fields in an `HTTPMessage`: a mapping-like object holding the parser’s original header values. urllib3 then constructs `HTTPHeaderDict`, its own header collection exposed to callers, while it builds the response. The change intervenes at that handoff, so it can give both holders the same cleaned values. [[diff:src-urllib3-connection.py:647-651]]

A folded header line, called `obs-fold`, contains a carriage-return/line-feed pair followed by spaces or tabs within one header value. The new value helper looks for CRLF plus trailing spaces or tabs and replaces that matched fold, including optional spaces or tabs before the CRLF, with one ordinary space. [[diff:src-urllib3-connection.py:80-88]]

### What happens to the parsed headers

The helper that processes all fields first gets every `(name, value)` pair from the `HTTPMessage`. It examines every value and replaces only the entries for which unfolding changed the string. The resulting list, named `header_items`, is the list used to create `HTTPHeaderDict`. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

When at least one value changed, the code also deletes the fields from the existing `HTTPMessage` and inserts the pairs from `header_items` back in their original list order. This preserves the `HTTPMessage` object itself while changing its stored header values, which matters because downstream code can hold and read that original parser object. The code comment identifies cookie jars as one such downstream consumer. [[diff:src-urllib3-connection.py:102-108]]

The rewrite does not run when no value changes. In that ordinary case, the list returned from `message.items()` is still used to construct `HTTPHeaderDict`, but the original `HTTPMessage` needs no rebuild because it already agrees with that list. [[diff:src-urllib3-connection.py:94-110]] [[diff:src-urllib3-connection.py:647-651]]

### One response, step by step

Consider a parsed `Set-Cookie` value of `a=1 \r\n two`. The value helper sees `"\r\n"`, so it runs the regular expression instead of returning immediately. The expression consumes the space before the CRLF, the CRLF itself, and the space after it; substitution produces `a=1 two`. [[diff:src-urllib3-connection.py:80-88]] [[diff:test-test_connection.py:226-244]]

That cleaned pair appears in `header_items` alongside the unchanged pairs. Because one pair changed, the code rebuilds the same `HTTPMessage` object from the complete cleaned list. It then constructs `HTTPHeaderDict` from that identical list, so the `Set-Cookie` value read through either holder is `a=1 two`. [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:236-249]] [[diff:src-urllib3-connection.py:647-651]]

This shared-list design is needed to prevent the two holders from disagreeing. Cleaning only while building `HTTPHeaderDict` would leave `HTTPMessage` with its raw CRLF value, which a consumer reading the parser mapping could still observe. The reason for synchronising the original mapping is stated in the code comment; the consequence of cleaning only the new collection follows from the two distinct holders and the rebuild logic. [[diff:src-urllib3-connection.py:102-108]] [[diff:src-urllib3-connection.py:647-651]]

### What the fast path actually promises

For an ordinary value such as `ordinary\tvalue`, the helper finds no `"\r\n"` and returns the original string unchanged. This preserves tabs that are part of an ordinary header value, and the unit and socket tests cover that case. [[diff:src-urllib3-connection.py:85-88]] [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:115-133]]

The fast path is narrower than “no line break”: it checks specifically for CRLF. A value containing a bare LF or lone CR does not contain `"\r\n"`, so the helper returns it unchanged; even if it reached the regular expression, that expression also matches CRLF only. The tests cover CRLF folds and a tab-only ordinary value, but they do not cover bare-LF or lone-CR values. [[diff:src-urllib3-connection.py:80-88]] [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]

For the CRLF `obs-fold` inputs this change handles, the socket test verifies the intended result in both places. It requires unfolded cookie values in `HTTPHeaderDict`, checks that no `HTTPHeaderDict` value in that test response contains CR or LF, and then requires the original `HTTPMessage` to expose the same unfolded cookie values and mixed-whitespace value. [[diff:test-with_dummyserver-test_socketlevel.py:124-146]]

```json
{"slower":{"cardId":"central"}}
```