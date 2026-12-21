Adding concrete header examples — pulling real values from the tests.::: example
```http
Fold-Space-Space: before \r\n after
HTTPMessage holds "before \r\n after"
```
Shows obs-fold preserved verbatim in HTTPMessage with a raw CRLF still in the value. [[diff:test-with_dummyserver-test_socketlevel.py:104-105]]
:::
::: example
```http
Set-Cookie: ___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900
```
Shows a Set-Cookie with obs-fold held in both HTTPMessage and HTTPHeaderDict, so a downstream cookie consumer could re-emit the raw CRLF. [[diff:test-with_dummyserver-test_socketlevel.py:101-102]]
:::
```json
{
  "card": "problem",
  "examples": [
    {
      "after": "An old server can split one header value across lines by putting a line break followed by spaces or a tab inside the value.",
      "values_from": ["test-with_dummyserver-test_socketlevel.py:104-105"]
    },
    {
      "after": "That raw line break then leaked into visible behaviour.",
      "values_from": ["test-with_dummyserver-test_socketlevel.py:101-102"]
    }
  ]
}
```