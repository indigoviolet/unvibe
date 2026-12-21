### The central idea [[card:central]] (revision 2)

The starting point is that one obs-fold leaves a raw line break in two places at once. HTTPMessage keeps the raw break because the parser preserves obs-fold verbatim, and the copy made from HTTPMessage kept the same raw break. So fixing only one copy would still leave the other copy broken. [[diff:src-urllib3-connection.py:647-651]]

The fix therefore cleans once, at the point where the response is built, and then hands the same cleaned list to both holders so neither copy keeps a raw line break. [[diff:src-urllib3-connection.py:647-651]]

The code calls that cleaning step normalize — in plain words, normalize is the code's name for checking each header value for obs-fold and doing unfolding on it, where unfolding means replacing each folded line break and its surrounding whitespace with one space. [[diff:src-urllib3-connection.py:80-88]]

That normalize step lives in the connection layer, in two small helpers called just before the headers view is built. In plain words, that placement means every response flowing through the `getresponse` conversion step gets unfolding once, in one place, rather than in each downstream consumer. The reason for centralizing there is inferred from the placement, not stated: one central unfolding avoids fixing the same value in many readers, but any code that reads HTTPMessage through a different path would not be covered. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

What normalize hands forward goes to two holders: HTTPMessage and HTTPHeaderDict — in plain words, HTTPHeaderDict is what urllib3 builds from the parsed response for callers to read. HTTPHeaderDict is built from the cleaned list, and HTTPMessage is rewritten in place to match that same cleaned list. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

That second rewrite matters because a caller can still see HTTPMessage after the response is built through _original_response — in plain words, _original_response is the stored original response object kept on the urllib3 response, whose `headers` is the same object as its `msg`, which is HTTPMessage. Some cookie consumers read HTTPMessage through that path rather than reading HTTPHeaderDict. If unfolding were applied only when building HTTPHeaderDict, HTTPMessage seen through _original_response would still contain raw CRLF while HTTPHeaderDict did not. [[diff:src-urllib3-connection.py:91-110]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]

In order, normalize does this:

1. Look at each value in HTTPMessage in order, keeping its name with it. [[diff:src-urllib3-connection.py:91-110]]
2. If the value contains no `"\r\n"`, return it unchanged through an early return, so ordinary values pass through untouched. [[diff:src-urllib3-connection.py:80-88]]
3. If it does contain `"\r\n"`, do unfolding by scanning for a line break surrounded by spaces and tabs and substituting one space for the whole run. [[diff:src-urllib3-connection.py:80-88]]
4. Remember whether any value actually changed. Only when at least one value changed, delete every field from HTTPMessage and re-insert the cleaned pairs in order, so HTTPMessage keeps its identity but now agrees with HTTPHeaderDict on names, order, and duplicates. [[diff:src-urllib3-connection.py:91-110]]
5. Build HTTPHeaderDict from that same cleaned list, so HTTPMessage seen through _original_response and HTTPHeaderDict agree. [[diff:src-urllib3-connection.py:647-651]]

[Example] Walk through one obs-fold in the order it happens. The wire carries `Set-Cookie: ___utmvbtouVBFmB=gZg` followed by CRLF plus four spaces and then `XbNOjalT: Lte; path=/; Max-Age=900` on the next line. HTTPMessage first stores the two physical lines as one value containing the embedded break plus the surrounding spaces: `___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900`. Normalize then does unfolding on that value, replacing that whole break-and-whitespace run with a single space. HTTPMessage is rewritten in place and HTTPHeaderDict is built from the same list, so both HTTPMessage seen through _original_response and HTTPHeaderDict expose `___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900`. [[diff:test-with_dummyserver-test_socketlevel.py:99-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]

The general rule the example shows is one space per obs-fold through unfolding, no matter how many spaces or tabs surrounded the break. The alternative of deleting the break would join two tokens with no separator, while keeping the surrounding whitespace verbatim would preserve alignment spaces that were never part of the value. The inferred reason for one space, attributed to the current header standard, is to keep one separator and no more; the reason is inferred from the standard cited in the description rather than stated in the code. Adjacent obs-fold sequences likewise do unfolding to one space each, so `one\r\n \r\n\tthree` becomes `one  three` with two spaces, and mixed runs such as `before \t\r\n\t  after` become `before after`. [[diff:test-test_connection.py:214-224]]

```json
{"slower": {"cardId": "central"}}
```