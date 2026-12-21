Adding concrete header examples to ground the unfolding rule.Pulling the real folded values from the tests to build the examples.::: example
```python
message["Set-Cookie"] = "a=1 \r\n two"
header_items = [("X-First", "one"), ("Set-Cookie", "a=1 two"), ("X-Second", "three"), ("Set-Cookie", "b=2")]
```
Shows the cleaned list handed to both holders so neither copy keeps a raw line break. [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:226-249]]
:::
::: example
```python
_normalize_header_value("ordinary\tvalue") == "ordinary\tvalue"
# Ordinary: one\t two stays "one\t two"
```
Shows values without a line break take the early return and pass through untouched. [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:115-133]]
:::
```json
{
  "examples": [
    {
      "after": "paragraph 1 - cleaned list to both holders",
      "values": ["a=1 \\r\\n two -> a=1 two", "duplicate Set-Cookie b=2"],
      "sources": ["src/urllib3/connection.py:91-110", "test/test_connection.py:226-249"]
    },
    {
      "after": "paragraph 2 - early return untouched",
      "values": ["ordinary\\tvalue", "Ordinary: one\\t two"],
      "sources": ["test/test_connection.py:214-224", "test/with_dummyserver/test_socketlevel.py:115-133"]
    }
  ]
}
```