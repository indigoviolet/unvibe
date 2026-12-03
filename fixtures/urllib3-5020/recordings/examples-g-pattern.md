::: example
```python
_normalize_header_value("ordinary\tvalue") == "ordinary\tvalue"
_normalize_header_value("before \t\r\n\t  after") == "before after"
```
Shows the fast path passing an ordinary value with a tab but no CRLF through untouched, while obs-fold undergoes unfolding to exactly one space. [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:115-133]]
:::
::: example
```http
Set-Cookie: ___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900
→ "___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900"
one\r\n \r\n\tthree → "one  three"
```
Shows one space per obs-fold giving one separator not zero or five spaces, and adjacent obs-fold undergoing unfolding to one space each. [[diff:test-with_dummyserver-test_socketlevel.py:99-127]] [[diff:test-test_connection.py:214-224]]
:::
::: example
```python
"before \r\n after" → "before after"  # Fold-Space-Space
"before\t\r\n\tafter" → "before after"  # Fold-Tab-Tab
"one \t\r\n\t  two\t \r\n \tthree" → "one two three"  # Fold-Mixed-Repeated
```
Shows every SP/HTAB combination, mixed runs, and repeated obs-fold undergoing unfolding to one space per obs-fold under the guarded pattern. [[diff:src-urllib3-connection.py:80-88]] [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:104-133]]
:::
```json
{
  "title": "Why this fold pattern examples",
  "examples": [
    {
      "after_paragraph": 1,
      "values": ["ordinary\\tvalue", "before \\t\\r\\n\\t  after"],
      "cites": ["diff:test-test_connection.py:214-224", "diff:test-with_dummyserver-test_socketlevel.py:115-133"]
    },
    {
      "after_paragraph": 2,
      "values": ["___utmvbtouVBFmB=gZg\\r\\n    XbNOjalT", "one\\r\\n \\r\\n\\tthree"],
      "cites": ["diff:test-with_dummyserver-test_socketlevel.py:99-127", "diff:test-test_connection.py:214-224"]
    },
    {
      "after_paragraph": 3,
      "values": ["before \\r\\n after", "before\\t\\r\\n\\tafter", "one \\t\\r\\n\\t  two\\t \\r\\n \\tthree"],
      "cites": ["diff:src-urllib3-connection.py:80-88", "diff:test-test_connection.py:214-224", "diff:test-with_dummyserver-test_socketlevel.py:104-133"]
    }
  ]
}
```