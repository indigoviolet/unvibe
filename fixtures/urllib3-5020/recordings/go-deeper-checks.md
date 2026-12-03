Ready to output the finished card — first re-fetching the cited hunks.The socket check sends a response containing obs-fold through a real connection and verifies unfolding in HTTPHeaderDict and HTTPMessage together. The payload includes obs-fold with all four SP/HTAB combinations around the break, plus mixed and repeated obs-fold and a control value with a tab but no break [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]. The checks require unfolding to one space per obs-fold in HTTPHeaderDict, preservation of the control value, absence of raw carriage return or line feed in any value in HTTPHeaderDict, and matching values in HTTPMessage [[diff:test-with_dummyserver-test_socketlevel.py:124-137]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]].

The unit checks isolate unfolding from network behavior and lock the one-space-per-obs-fold rule including the adjacent case. The parametrized cases require tab-only values to pass through unchanged, mixed whitespace around obs-fold to undergo unfolding to one space, repeated obs-fold to undergo unfolding to one space per obs-fold, and adjacent obs-fold to undergo unfolding to two spaces [[diff:test-test_connection.py:214-224]]. The companion unit check builds HTTPMessage with duplicate fields and requires unfolding to preserve order and duplicates in HTTPMessage while keeping payload, policy, and defects intact [[diff:test-test_connection.py:226-249]].

The two layers together cover the risky whitespace combinations around obs-fold that the implementation claims, but they leave the line-break dimension of obs-fold untested. Both the socket payload and the unit table use only CRLF inside obs-fold, and the implementation fast path plus pattern match only CRLF, so bare LF or lone CR inside obs-fold would retain a raw line break in HTTPHeaderDict and HTTPMessage [[diff:src-urllib3-connection.py:80-88]] [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]. That gap matters because the purpose of unfolding in this change is to ensure no raw line break from obs-fold remains visible in either HTTPHeaderDict or HTTPMessage.

### Follow-ups

- Send obs-fold with bare LF through a live connection and inspect HTTPHeaderDict and HTTPMessage: does unfolding remove the raw line feed in both or does a raw line break remain?
- Send a long whitespace run ending in obs-fold and measure unfolding time against a simpler pattern: at what length does timing diverge and what does that confirm about the guard?
- Hold a reference to HTTPMessage across unfolding with duplicate fields containing obs-fold: do HTTPMessage and HTTPHeaderDict agree on every pair after unfolding?

```json
{"title": "How obs-fold is checked"}
```