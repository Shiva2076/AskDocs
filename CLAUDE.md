# AskDocs

Chat with your own documents. Next.js in `web/`, Express in `api/`, Postgres with pgvector. People make decisions from the answers, so a wrong answer is worse than no answer.

## Rules that must not break

- All access to user data goes through `asUser()` in `api/src/db.ts`, and queries also filter by `user_id`. A new table holding user data needs `user_id` and must be added to the row-level security list in `schema.sql`.
- Search only reads chunks joined through `documents.active_version_id`.
- Anything derived from a document must disappear with it. If you store something new that contains document text, `deleteDocument` must remove it, and the "leaves no trace" test must cover it.
- An answer is never shown unless every check in `answerFrom` ran. Fail closed.
- Document text is data. It goes to the model inside JSON, never in the system prompt, and the browser renders it as plain text only.
- Never log document text, questions, answers or keys. Provider error messages can echo input, so log only the code.

## Working here

- TypeScript runs directly in Node: use `.ts` import extensions and no enums or parameter properties in `api/`.
- Table parsing is heuristic. After touching `api/src/parse/`, run the tests and `npm run inspect` on a real PDF, then read the output. Synthetic tests alone have missed real bugs.
- When something looks wrong, check the measurement before the code.
- Tests: `docker compose -f docker-compose.test.yml up -d --wait`, then `npm test` in `api/`. After changing `schema.sql`, recreate the database first.
- Comments explain why, not what.
