---
added: 2026-12-15
updated: 2026-12-15
decision-makers:
  - name: ChanHaeng Lee
    email: 2chanhaeng@fedify.org
    website: https://chomu.dev/
    fediverse: "acct:2chanhaeng@hackers.pub"
    github: 2chanhaeng
  - name: Hong Minhee
    email: hongminhee@fedify.org
    website: https://hongminhee.org/
    fediverse: "acct:hongminhee@hollo.social"
    github: dahlia
  - name: Hyeonseo Kim
    email: gaebalgom@fedify.org
    website: https://gaebalgom.work/
    fediverse: "acct:gaebalgom@hackers.pub"
    github: dodok8
  - name: Jiwon Kwon
    email: kwonjiwon@fedify.org
    website: https://kwonjiwon.org/
    fediverse: "acct:z9mb1@hackers.pub"
    github: sij411
---

ADR 0000: Architecture decision records
=======================================

Context and problem
-------------------

DrFed's internals documentation explains how the system works today.  The
reasons for a design can be spread across the code, commit messages, and
GitHub Discussions.  When an upstream library changes or a compatibility
constraint goes away, a contributor needs to know whether the design still
serves its purpose under the new conditions.

We need a place to record decisions that affect package boundaries, public
interfaces, persistent data, or other parts of DrFed that are hard to change.
The records should be easy to find from the code and documentation and should
preserve the reasoning behind designs that DrFed has since replaced.


Decision
--------

Keep architecture decision records (ADRs) as Markdown files under *docs/adr/*.
Give each ADR the next available four-digit number, a short slug, and a single
top-level heading that starts with `ADR NNNN:`.  The number in the heading
matches the filename, as in *0000-architecture-decision-records.md*.

### What to record

Write one ADR per decision.  Use the following sections.

 -  *Context and problem* explains what needs to be solved, who or what is
    affected, and which constraints matter.
 -  *Decision* states the choice and its scope.  Include API details when they
    are part of the decision.  For a decision about direction, describe what
    the implementation is free to decide.
 -  *Rationale* explains why the choice fit the circumstances at the time.
    Include the costs or limitations it introduces and any conditions that
    would warrant revisiting it.

Add *Alternatives considered* when there were other serious options.  For
each option, explain why it was ruled out under the conditions at the time.
If relevant GitHub issues, pull requests, or discussions document the
decision process, include links to them in the body.  Put each link near
the point it supports, or group links about the whole decision under
*Discussion history*.  Keep the decision and its rationale understandable on
their own.

### Frontmatter

Start each record with YAML frontmatter.

| Field             | Meaning                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------- |
| `added`           | Required. The date the record was first added, in `YYYY-MM-DD` format.                       |
| `updated`         | The date of the latest edit, in the same format. Set it on edits to the body or frontmatter. |
| `decision-makers` | Required. A list of one or more people who made the decision.                                |
| `replaced-by`     | A relative Markdown file path to the ADR that supersedes this one.                           |
| `replaces`        | A relative Markdown file path to the ADR this one supersedes.                                |
| `related`         | A list of relative Markdown file paths to other relevant ADRs.                               |

Each `decision-makers` entry requires a `name` and at least one public contact
field.  Use `email` for an email address, `website` for a URL, `fediverse` for
an `acct:` URI, or `github` for a GitHub username such as `dahlia`.  A person
may list more than one contact field.  Omit optional fields until they apply.

### When a decision changes

An ADR is established after it has been merged into `main` and the change it
records has shipped in a tagged DrFed release.  Both stable releases
(`latest`) and prereleases (`next`) count.  For a decision that consists of
documentation, such as this one, use the first tagged release whose source
includes the ADR.  Until both conditions are met, revise the decision in place.

To change an established decision, add a new ADR.  Set `replaces` in the new
record and `replaced-by` in the old one in the same pull request.  Explain what
changed or why the same trade-offs now warrant a different choice.  Preserve
the old decision and its reasoning.  Editorial corrections, repaired links, and
metadata updates can be made in place.  Keep `added` fixed and set `updated`
on each edit, including edits that only add a replacement link.

### Where to find and cite ADRs

Keep the ADR index in *docs/adr/README.md* in number order for readers
browsing the GitHub repository.  Use a VitePress route rewrite to publish it at
*/adr/* and link to it from the Internals sidebar.  Publish each ADR as its
own page.  On those pages, render the dates, decision makers with their contact
links, and relationships from the frontmatter.  Show a prominent link to the
successor on a superseded ADR.  Keep superseded records in the index and link
to their successors.

When an internals document explains a design covered by an ADR, link to the
record where the design is discussed.  In documentation, including other
ADRs, use the ADR number as link text and a relative path to the Markdown file.
For example, an internals document can cite
[ADR 0000](../adr/0000-architecture-decision-records.md).  When a commit puts
a decision into effect or enforces a constraint it sets, a short note in the
commit body can explain the connection.  Cite the ADR number in plain text.


Rationale
---------

Recording the constraints and assumptions behind a decision gives
contributors a way to check whether the original reasons still support the
design when those conditions change.

Recording why serious alternatives were ruled out lets contributors
reconsider those options without reconstructing the original comparison.  If
an upstream dependency gains a capability that a rejected option needed, for
example, the reason for ruling it out may no longer apply.

Links to GitHub issues, pull requests, and discussions preserve a path back
to the decision process.  The ADR captures the conclusion and the reasons
that carried the most weight.  The original threads let readers trace
specific objections, evidence, or revisions to the proposal when they need
that detail.

Markdown keeps each decision beside the code it affects and lets contributors
read and review it through the same GitHub workflow as the code.  Numbered
filenames give contributors a stable way to cite decisions.  Frontmatter
gives the documentation site one place to read the dates, decision makers,
and links between decisions.

The first tagged release is the point at which we commit to preserving the
reasoning as it was when the decision shipped.  DrFed publishes `dev` builds
after successful pushes to `main`, so using those builds as the cutoff would
leave little room to revise a decision after merge.  Once a tagged release
ships it, a successor record lets readers recover the reasons behind either
version of the design.


Alternatives considered
-----------------------

 -  Adopt the full [MADR template].  Its separate fields and sections
    suit decisions that need more formal review.  The smaller DrFed format
    keeps the problem, choice, and reasoning easy to find while leaving room
    for detail when a decision warrants it.
 -  Freeze the record at merge.  That would provide a fixed history sooner,
    but during development it would require a new ADR even when the design
    changes before its first tagged release.
 -  Link *docs/adr/index.md* to *README.md* with a symbolic link.  The
    VitePress build would publish the same index under two URLs.  A route
    rewrite gives the GitHub directory and the documentation site one
    shared source and a single URL on the site.

[MADR template]: https://github.com/adr/madr/blob/develop/template/adr-template.md
