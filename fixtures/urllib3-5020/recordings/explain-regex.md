Explaining that single-space replacement — pulling the exact code to ground it.It means `unfolding`: each `obs-fold` run — optional pre-break spaces/tabs + CRLF + required trailing spaces/tabs — matched by `_OBSOLETE_FOLD_RE` is substituted with `" "` via `.sub(" ", value)` [[diff:src-urllib3-connection.py:80-88]].

That gives one separator per fold, not zero and not the original alignment whitespace: `before \r\n after` becomes `before after`, and adjacent folds each contribute one space. Deleting would join tokens with no separator; keeping the raw run would leave raw CRLF and alignment spaces in the value.

That is what lets the invariant hold: after `getresponse`, neither `HTTPMessage` nor `HTTPHeaderDict` carries a raw CRLF from `obs-fold`, and both agree on the unfolded value.

```json
{"anchor": {"quote": "replaces each match with a single space", "block": "card:central#b1"}}
```