## The problem

The `beta` helper in `app.py` still returns the placeholder value from the base change [[diff:app.py:1-5]].

## Related PRs

This PR is the middle of its stack: [acme/related#11](https://github.com/acme/related/pull/11) established the base value, this PR bumps it, and [acme/related#13](https://github.com/acme/related/pull/13) builds the top change next [[diff:app.py:1-5]]. It follows up on [acme/related#20](https://github.com/acme/related/pull/20), which laid the groundwork, and borrows the idea from [acme/related#21](https://github.com/acme/related/pull/21).

## The central idea

Bump the placeholder to the value the middle change needs.

## Decisions and questions

### Decisions

- Bumped the value in place rather than reworking the helper [[diff:app.py:4-5]].

```json
{"pendingCards": [{"id": "g-r1", "label": "Why bump the value", "why": "Lets you judge whether the bump is the right next step."}, {"id": "g-r2", "label": "What the top change assumes", "why": "Lets you judge what the later PR builds on."}, {"id": "g-r3", "label": "How the follow-ups relate", "why": "Lets you judge whether the referenced PRs cover the rest."}]}
```
