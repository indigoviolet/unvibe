# unfolding

## What unfolding is

unfolding is replacing each obs-fold with a single space.

In this change unfolding scans each value in HTTPMessage for CRLF with surrounding SP/HTAB and substitutes one space for the whole run. [[diff:src-urllib3-connection.py:80-88]] [[desc:d-p1]]

Values without CRLF take an early return and pass through untouched, and HTTPMessage is rewritten only when at least one value required unfolding. [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:91-110]]

The step runs where HTTPMessage is converted into HTTPHeaderDict, so after unfolding neither HTTPMessage nor HTTPHeaderDict contains raw CRLF from obs-fold. [[diff:src-urllib3-connection.py:647-651]] [[desc:d-p2]]

## Why unfolding matters here

Downstream cookie consumers can read HTTPMessage directly rather than HTTPHeaderDict, so leaving obs-fold in HTTPMessage would allow re-emission of raw CRLF on a later request. unfolding once at build time and rebuilding HTTPMessage in place lets HTTPMessage match HTTPHeaderDict on each name-value pair including duplicates and order. [[desc:d-p2]] [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

The change chooses unfolding to one space rather than deleting CRLF or keeping surrounding whitespace verbatim. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]] The inferred reason is deletion would join two tokens with no separator while keeping verbatim whitespace would preserve alignment spaces never part of the value.

The pattern starts the optional whitespace match at the beginning of a whitespace run to avoid quadratic backtracking for long values, trading a harder-to-read pattern for linear-time behavior for unfolding. The reason is stated in code. [[diff:src-urllib3-connection.py:80-88]]

## Example

A response carries `Set-Cookie: ___utmvbtouVBFmB=gZg` followed by CRLF plus four spaces then `XbNOjalT: Lte; path=/; Max-Age=900`. Before unfolding HTTPMessage holds `___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900`. After unfolding both HTTPMessage and HTTPHeaderDict hold `___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900`. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]] [[diff:test-with_dummyserver-test_socketlevel.py:124-146]]

Other values from the change show one space per obs-fold through unfolding: `before \t\r\n\t  after` becomes `before after`; `one\r\n two\t\r\n\tthree` becomes `one two three`; adjacent obs-fold in `one\r\n \r\n\tthree` becomes `one  three` with two spaces. [[diff:test-test_connection.py:214-224]]

Minimal implementation of unfolding is `_OBSOLETE_FOLD_RE.sub(" ", value)` with fast path `if "\r\n" not in value: return value`. [[diff:src-urllib3-connection.py:80-88]]

```d2
direction: left to right
r1: "HTTPMessage\nkeeps obs-fold" {
  link: "diff:src-urllib3-connection.py:647-651"
}
r1.class: [bad]
u1: "unfolding\nto one space" {
  link: "diff:src-urllib3-connection.py:80-88"
}
u1.class: [ok]
s1: "HTTPMessage +\nHTTPHeaderDict after unfolding" {
  link: "diff:src-urllib3-connection.py:91-110"
}
s1.class: [ok]
r1 -> u1 -> s1
```

### Follow-ups

- If HTTPMessage holds LF-only obs-fold without CRLF, does unfolding leave raw LF in HTTPMessage and HTTPHeaderDict? Pre-baked: place `a=1\n two` in HTTPMessage, apply unfolding, check HTTPMessage and HTTPHeaderDict for `\n`.
- Does each adjacent obs-fold produce one space through unfolding? Pre-baked: place `one\r\n \r\n\tthree` in HTTPMessage and verify HTTPMessage and HTTPHeaderDict hold `one  three`.
- Does rebuilding HTTPMessage preserve order and duplicates so HTTPMessage matches HTTPHeaderDict? Pre-baked: load HTTPMessage with `X-First`, duplicate `Set-Cookie` with obs-fold and `X-Second`, apply unfolding, compare items in HTTPMessage with items in HTTPHeaderDict.

```json
{"title": "unfolding"}
```