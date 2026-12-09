Yes — unpacking that double space.Confirmed the adjacent-folds case — now grounding the one-space-per-fold rule.Yes — that input contains two back-to-back `obs-fold` sequences, and `unfolding` gives one space per fold, so two spaces is the contract, not zero or one. [[diff:src-urllib3-connection.py:80-88]] [[diff:test-test_connection.py:214-224]]

Each match of optional pre-break whitespace plus CRLF plus required trailing whitespace is substituted with `" "` via `.sub(" ", value)` [[diff:src-urllib3-connection.py:80-88]]. The parametrized case is the adjacent-folds lock-in alongside the single-fold and mixed-whitespace cases [[diff:test-test_connection.py:214-224]].

```json
{"anchor": {"quote": "one  three", "item": "diff:test-test_connection.py:220", "hunk": "h:test-test_connection.py:b33779988cee5f8a"}}
```