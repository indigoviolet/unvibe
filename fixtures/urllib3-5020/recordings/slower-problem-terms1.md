### The problem [[card:problem]]

[Background] A response arrives as bytes on a socket. It is not yet headers. It is just a stream of characters that has to be interpreted step by step. [[desc:d-p1]]

1. First, Python's `http.client` parser reads the status line and the header fields. It stores what it read into a mapping called HTTPMessage — in plain words, HTTPMessage is the dictionary-like object where the parser keeps the headers exactly as it first read them from the socket. That is the first interpretation of the bytes. [[desc:d-p1]] [[diff:src-urllib3-connection.py:647-651]]
2. Next, urllib3's connection copies that HTTPMessage into its own headers view before handing a response object to the caller. The place that does this copying is the `getresponse` path — in plain words, `getresponse` is the conversion step that turns HTTPMessage into urllib3's headers view and response wrapper. [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]]
3. Finally, cookie handling further down the stack reads the values back out. It can read either copy: it can read urllib3's headers view, or it can read HTTPMessage directly. Some cookie consumers read HTTPMessage directly rather than urllib3's copy. That is why there are two holders that both matter, not one. [[desc:d-p2]]

That pipeline gives three building blocks that matter here. The parser owns the first interpretation of the bytes in HTTPMessage. The connection's `getresponse` path owns the conversion from HTTPMessage into urllib3's headers view and response wrapper. Downstream cookie consumers read the values back out, and some of them read HTTPMessage directly rather than urllib3's copy. [[desc:d-p1]] [[desc:d-p2]] [[diff:src-urllib3-connection.py:647-651]]

What went wrong with folded lines

An old server can split one header value across two physical lines. It does this by putting a line break followed by spaces or a tab inside the value. The line break on the wire is CRLF — in plain words, CRLF is the two-character end-of-line marker, carriage-return followed by line-feed (`\r\n`). The current standard calls that whole sequence an obs-fold — in plain words, obs-fold is one header value split across lines by a CRLF followed by at least one space or tab. [[desc:d-p1]] [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]

The parser preserves that obs-fold verbatim inside the value. It does not clean it. So the string stored in HTTPMessage still contains a raw CRLF from the obs-fold. Raw here means the CRLF characters are still inside the value, not removed and not replaced. [[desc:d-p1]]

That raw CRLF from the obs-fold then leaked into visible behaviour. A `Set-Cookie` line that contained obs-fold stayed folded in both holders: it stayed folded in urllib3's headers view and it stayed folded in HTTPMessage. So a cookie consumer such as Requests did not see one clean value. Instead it could re-emit the raw CRLF from the obs-fold on a later request. [[desc:d-p2]] [[diff:test-with_dummyserver-test_socketlevel.py:99-127]]

[Example] Walk through one obs-fold in order. The wire carries `Set-Cookie: ___utmvbtouVBFmB=gZg` followed by CRLF plus four spaces and then `XbNOjalT: Lte; path=/; Max-Age=900` on the next line. The parser stores the two physical lines as one value in HTTPMessage containing the embedded CRLF plus the surrounding spaces: `___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900`. Because neither HTTPMessage nor urllib3's headers view cleans that obs-fold, both expose the value with the raw CRLF still inside. A cookie consumer reading either holder then sees the raw CRLF and can send it back out on the next request, instead of seeing one unfolded value. [[desc:d-p1]] [[desc:d-p2]] [[diff:test-with_dummyserver-test_socketlevel.py:99-127]]

```json
{"slower": {"cardId": "problem"}}
```