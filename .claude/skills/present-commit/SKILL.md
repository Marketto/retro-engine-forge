---
name: present-commit
description: Show the human one finished commit so that they can understand it and write its message - the bug as the player sees it, the complete diff, a plain explanation, proofs on every game version, doubts and points for the message. Use whenever a commit or its message is to be reviewed, one commit per reply (rule R35).
---

# Present a commit

Only a commit that is ready: evidence from every original that shares the code (R12, R33), played before and after (R17),
`forge check` clean. If something is missing, do it first; if it cannot be done, say it at the top.

One commit per reply, nothing else in it. Every time the human is asked about a commit or its message, the code is there
again: they should never have to ask for it. In the human's language, at their level (ask once which languages they know):

1. **Title** (scratch) and how many are left.
2. **Bug**: what the player sees, with a scene that was checked in the scripts or in game.
3. **Code**: the complete diff in a `diff` block. Over about 60 lines: the parts that matter, and where the rest is.
   Then two or three sentences on what it does, comparing with a language the human knows if that helps.
4. **Origin and alternatives** (R36): who wrote the lines touched, and which shorter ways were considered.
5. **Proofs**: a table, one row per game version, before / after / original with its address. Keep apart what was seen in
   game, read in the assembly, and only deduced. The source is `forge proofs coverage` (R34).
6. **Doubts and choices**, only if there are any, with a recommendation.
7. **Points for the message** (R2): bullets with facts and addresses. The human writes the text.

Then stop and wait. When the human gives the text: check every new claim in it before it is used, point out mistakes of
fact or language and let them decide; to apply it for them follow R38. Then record the final title and go on to the next.
