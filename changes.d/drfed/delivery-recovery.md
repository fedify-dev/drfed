---
links:
  '#196': https://github.com/fedify-dev/drfed/issues/196
  '#212': https://github.com/fedify-dev/drfed/pull/212
---
 -  The server now delivers through a message queue that retries failed
    deliveries, kept in PostgreSQL when it is used, and resumes at startup the
    sends a stopped server left unfinished. [[#196], [#212] by ChanHaeng Lee]
