Browse and search instance resources
====================================

In **Workspace**, open a local instance and find **Resources**. Choose
**Activities**, **Objects**, or **Collections** to browse what the instance
created or received, without opening an actor first. **Load more** appends
another page. The lists are ordered by when DrFed registered each resource,
not when it was published or delivered.

Select a resource's IRI to open its revision history. A locally saved
resource can appear even if it was never sent. For a received resource,
DrFed can link to the latest inbound delivery you can read and to the
revision that delivery preserved. The delivery records what arrived;
the revision shows the saved document. **No saved revisions** means the
resource is listed but has no revision history to show.


Search objects
--------------

On the same instance page, enter an expression in **Search objects** and
select **Search**. Search always checks objects in the selected instance,
even when **Activities** or **Collections** is open. It uses the time you
submit the query as the cutoff. The page address keeps the query and cutoff,
so returning from a matched revision restores the search. Select **Clear**
to remove the search from the address. The page shows up to 20 matches. If
there are more, narrow the query.

Find objects whose `content` contains a phrase:

~~~~ text
.<https://www.w3.org/ns/activitystreams#content> ~= "hello world"
~~~~

`~=` ignores case and matches the text literally. For example, `"100%"`
matches the text `100%`; `%` and `_` are not wildcards.

Find objects whose `name` is exactly `Release notes`:

~~~~ text
.<https://www.w3.org/ns/activitystreams#name> = "Release notes"
~~~~

`.<IRI>` names a property in the expanded JSON-LD document. Use the full
property IRI, not a short name like `.content`. DrFed does not fetch that
IRI to run the query.

Click a result to open the exact revision that matched. It may be older
than the current revision: for example, this instance may have received
the earlier version but not the later one. Search checks one revision per
object, not its full history. If the selected revision doesn't match,
DrFed won't try an earlier one.


Compare timestamps
------------------

Use `TIME` followed by a double-quoted timestamp with an explicit UTC
offset, such as `TIME "2026-12-01T00:00:00Z"` or
`TIME "2026-12-01T09:00:00+09:00"`. Both examples represent the same
instant. A timestamp without an offset is not accepted.

| Operator | Matches timestamps             |
| -------- | ------------------------------ |
| `<`      | Before the given instant       |
| `<=`     | At or before the given instant |
| `>`      | After the given instant        |
| `>=`     | At or after the given instant  |

For example, find objects with a `published` timestamp on or after
December 1, 2026 (UTC):

~~~~ text
.<https://www.w3.org/ns/activitystreams#published> >= TIME "2026-12-01T00:00:00Z"
~~~~

These operators compare a timestamp in the selected revision's document,
not when DrFed received or stored it. They don't change the search cutoff.
A missing property or a plain string that only looks like a timestamp
doesn't match a time comparison.
