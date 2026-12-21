Explaining that cookie-consumer detail — pulling the cited code sections.There are two holders that have to agree. `getresponse` builds HTTPHeaderDict from HTTPMessage [[diff:src-urllib3-connection.py:647-651]], but HTTPMessage stays reachable as `r._original_response.msg`, which is the same object as `r._original_response.headers` [[diff:test-with_dummyserver-test_socketlevel.py:139-146]].

So cleaning only HTTPHeaderDict would leave raw CRLF from obs-fold in HTTPMessage. A cookie consumer reading HTTPMessage directly would still see and re-emit that raw CRLF. That is why the change does unfolding once and then deletes every field from HTTPMessage and re-adds the result of unfolding in order, preserving identity while making HTTPMessage and HTTPHeaderDict agree [[diff:src-urllib3-connection.py:91-110]]. The comment states the intent as keeping HTTPMessage in sync for cookie jars [[diff:src-urllib3-connection.py:102-108]].

The socket check pins the contract: HTTPHeaderDict and HTTPMessage must both expose the result of unfolding for the `Set-Cookie` containing obs-fold, with no raw CRLF in either holder [[diff:test-with_dummyserver-test_socketlevel.py:124-146]].

### Follow-ups
- What breaks on the next request if HTTPMessage keeps raw CRLF from obs-fold while HTTPHeaderDict holds the result of unfolding?

```json
{
  "anchor": {
    "quote": "Cookie consumers such as Requests read the message",
    "block": "card:problem#b2"
  }
}
```