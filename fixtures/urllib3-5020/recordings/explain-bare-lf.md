Explaining that untouched case — pulling the exact pattern to ground it.A break without trailing `SP`/`HTAB` is left as-is because the pattern requires trailing whitespace to count as `obs-fold` — `\r\n[ \t]+` — with only an optional pre-break run [[diff:src-urllib3-connection.py:80-88]].

That is what keeps `unfolding` narrow: it replaces only the break-plus-whitespace run defined as `obs-fold` with one space via `.sub(" ", value)` [[diff:src-urllib3-connection.py:80-88]], so ordinary header boundaries or stray breaks that lack the continuation whitespace are not merged into the value. Ordinary values without `\r\n` take the early return for the same reason [[diff:src-urllib3-connection.py:80-88]].

```json
{"anchor": {"quote": "not followed by whitespace is untouched", "item": "card:decisions#b6"}}
```