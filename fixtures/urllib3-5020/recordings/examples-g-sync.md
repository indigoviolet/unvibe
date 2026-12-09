Adding concrete sync examples — pulling real header values from the change.::: example
```python
HTTPMessage holds "___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900"
HTTPHeaderDict holds "___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900"
```
Shows unfolding applied only when building HTTPHeaderDict would leave HTTPMessage with raw CRLF from obs-fold while HTTPHeaderDict has one space, so a cookie consumer reading HTTPMessage directly would still observe and re-emit the raw CRLF from obs-fold. [[diff:test-with_dummyserver-test_socketlevel.py:99-127]] [[diff:src-urllib3-connection.py:647-651]]
:::
::: example
```python
message_items = [("X-First", "one"), ("Set-Cookie", "a=1 \r\n two"), ("X-Second", "three"), ("Set-Cookie", "b=2")]
unfolded = [("X-First", "one"), ("Set-Cookie", "a=1 two"), ("X-Second", "three"), ("Set-Cookie", "b=2")]
```
Shows unfolding once then deleting every field from HTTPMessage and re-adding the pairs in order, so HTTPMessage and HTTPHeaderDict agree on names, order, and duplicates while HTTPMessage retains order, duplicates, payload, policy, and defects. [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:226-249]]
:::
::: example
```python
r.headers.getlist("set-cookie") == ["___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900", "ordinary=1; Path=/"]
r._original_response.msg.get_all("set-cookie") == ["___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900", "ordinary=1; Path=/"]
```
Shows HTTPHeaderDict and HTTPMessage agreeing on the `Set-Cookie` pair produced by unfolding of obs-fold, with `r._original_response.headers is r._original_response.msg` and `r._original_response.msg["fold-mixed-repeated"] == "one two three"` pinning identity and the mixed-whitespace case. [[diff:test-with_dummyserver-test_socketlevel.py:124-146]]
:::
```json
{"card": "g-sync"}
```