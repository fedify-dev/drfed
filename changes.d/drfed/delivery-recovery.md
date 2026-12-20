---
links:
  '#196': https://github.com/fedify-dev/drfed/issues/196
  '#212': https://github.com/fedify-dev/drfed/pull/212
---
 -  The server now delivers through a message queue that retries failed
    deliveries, kept in PostgreSQL when it is used, and tries at each start to
    hand over again the sends a stopped server left unfinished; one that fails
    again is logged and left for the next start.
    [[#196], [#212] by ChanHaeng Lee]
