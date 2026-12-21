```d2
direction: right
msg: "HTTPMessage\nwith obs-fold" {link: "diff:src-urllib3-connection.py:647-651"}
unfold: "unfolding\none space" {link: "diff:src-urllib3-connection.py:80-88"}
fast: "early return\nuntouched" {link: "diff:src-urllib3-connection.py:80-88"}
items: "cleaned list" {link: "diff:src-urllib3-connection.py:91-110"}
msg_clean: "HTTPMessage\ncleaned" {link: "diff:src-urllib3-connection.py:91-110"}
hdict: "HTTPHeaderDict\ncleaned" {link: "diff:src-urllib3-connection.py:647-651"}
msg_clean.class: [ok]
hdict.class: [ok]
msg -> unfold: "has break" {link: "diff:src-urllib3-connection.py:80-88"}
msg -> fast: "no break" {link: "diff:src-urllib3-connection.py:80-88"}
unfold -> items
fast -> items
items -> msg_clean
items -> hdict
```

HTTPMessage with obs-fold goes to unfolding when a break is present and to early return when no break is present, both feeding the same cleaned list [[diff:src-urllib3-connection.py:80-88]].
The cleaned list rewrites HTTPMessage and builds HTTPHeaderDict so neither keeps a raw line break [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]].
Each unfolding gives one space while values without a break pass through untouched.

```json
{"card": "central", "links": ["diff:src-urllib3-connection.py:80-88", "diff:src-urllib3-connection.py:91-110", "diff:src-urllib3-connection.py:647-651"]}
```