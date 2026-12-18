---
links:
  '#141': https://github.com/fedify-dev/drfed/issues/141
---
 -  Added a raw JSON editor for building activities and objects, linked
    from each instance page.  It highlights JSON syntax, shows a JSON
    syntax error at its location, validates the document on the server for
    the selected actor and kind without saving it, and lists the server's
    diagnostics with their field paths.  Once a document is validated, Save
    creates exactly what was validated and links to the saved resource.
    Its Format button, also bound to Shift+Alt+F, reindents the text
    without changing anything but whitespace, so duplicate keys and number
    spellings stay as written.  A byte order mark at the start of pasted
    text is removed.  [[#141]]
