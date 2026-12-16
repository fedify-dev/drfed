---
name: draft-adr
description: >-
  Draft or revise a DrFed architecture decision record (ADR), including
  replacing an established decision. Use when asked to write, revise, or
  supersede an ADR, or to turn a DrFed design discussion into an ADR.
---

Draft a DrFed ADR
=================

Read *CONTRIBUTING.md* and *docs/adr/0000-architecture-decision-records.md*
in the target checkout. Prefer the local ADR 0000 to the
[published copy][ADR 0000]. While ADR 0000 is under review, its branch may
be the only source. Check the ADRs, code, and discussion threads that bear
on the decision, and follow the repository's English and Markdown conventions.

[ADR 0000]: https://github.com/fedify-dev/drfed/blob/main/docs/adr/0000-architecture-decision-records.md


Establish what was decided
--------------------------

Use the user's brief and the project record to identify the choice, its
scope, and who made it. Cover one decision per ADR. If the team is still
weighing the options, describe the proposed direction as a draft when you
deliver it and list the questions still open. Confirm missing names or
public contact details. Authorship alone doesn't establish who made the
decision.

 -  *Context and problem* describes the problem, who or what it affects, and
    the constraints that shaped the choice.
 -  *Decision* states what was chosen and where it applies. Include API
    details if the decision settles them. If the decision sets a direction,
    explain which details are left to the implementation.
 -  *Rationale* explains why the choice fit the constraints, assumptions,
    evidence, and costs at the time. Name concrete changes that could make
    the original reasons stop applying.
 -  *Alternatives considered* records why each serious alternative was ruled
    out under the same conditions, so readers can revisit it later. Flag
    gaps in the evidence when you deliver the draft.

Link to verified GitHub issues, pull requests, and discussions that
document how the decision was made. Point to the relevant comment or
thread when it supports a specific point. Gather links about the whole
decision in a short *Discussion history* section if useful. The ADR must
be understandable without opening the supporting links.


Write or revise the record
--------------------------

For a new record, take the next available four-digit number under
*docs/adr/*. Use a filename like *0007-example-decision.md* and a single H1
like `ADR 0007: Example decision`. Set `added` and a nonempty
`decision-makers` list in YAML frontmatter. Each entry needs a `name` and
at least one public contact field from `email`, `website`, `fediverse`
(an `acct:` URI), and `github` (a username). Use `YYYY-MM-DD` dates. Keep
`added` fixed and set `updated` on edits to the body or frontmatter.

An ADR becomes established once it is on `main` and the change it records
has shipped in a tagged stable release or prerelease. For a
documentation-only decision, use the first tagged release whose source
includes the ADR. Automatic `dev` builds leave the ADR open to revision.
If the release history is unclear and affects how you edit the record,
check the relevant tags or ask.

Revise an unestablished ADR in place. To change an established decision,
write the next ADR and explain what changed. List the relative paths to its
immediate predecessors in `replaces`, using a YAML sequence even for one
entry. In each predecessor, set `replaced-by` to the new record's relative
path and update `updated`. Preserve each predecessor's decision and
rationale. Editorial fixes and metadata
corrections can still be made in place. Use `related` for a list of
relative paths to other relevant ADRs. Omit optional fields until they
apply.

In Markdown prose, cite other records as
`[ADR 0007](./0007-example-decision.md)`, adjusting the path from the current
file. When adding an ADR, keep the existing index in number order and label
each superseded entry with a link to its successor. If the task includes related
internals docs, link the ADR where those docs explain the decision. If the
user asks for a commit, the commit message can cite the ADR number in plain
text.

Check the draft against ADR 0000. Verify relative links and check that the
`replaces` and `replaced-by` fields point to each other's records. Run the
project's Markdown checks when editing the checkout. Deliver the draft and
note any facts still to confirm.
Treat drafting, implementing, committing, and publishing as separate
requests.


Examples
--------

Read [ADR 0000](../../../docs/adr/0000-architecture-decision-records.md)
for a complete record. For an example of supersession, suppose ADR 0008
replaces ADR 0007. In *0008-new-decision.md*, include this field alongside
the required frontmatter:

~~~~ yaml
replaces:
  - ./0007-example-decision.md
~~~~

In *0007-example-decision.md*, add the reverse link and update the date:

~~~~ yaml
updated: 2026-12-16
replaced-by: ./0008-new-decision.md
~~~~
