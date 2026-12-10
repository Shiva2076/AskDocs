# AskDocs

Upload your documents, ask questions in plain language, and see the exact page every statement came from. If the documents don't answer the question, the app says so.

## Run it

You need Docker and a free API key from [console.groq.com/keys](https://console.groq.com/keys).

1. Copy `.env.example` to `.env` and paste the key after `LLM_API_KEY=`.
2. Start everything:

   ```
   docker compose up --build
   ```

3. Open http://localhost:3000 and create an account.

The first build takes several minutes because it downloads the embedding model into the image. Later starts take seconds. If port 3000 is taken, add `WEB_PORT=3001` to `.env`.

Without a key you can still sign up and upload, and the app explains what is missing when it comes to questions.

## How it works

```
Browser → Next.js (web) → Express (api) → Postgres + pgvector (db)
                                       ↘ Groq, for writing and checking answers
```

**Reading a file.** Parsing runs in a separate worker thread with a memory cap, a deadline and no access to secrets. For PDFs, the text positions and drawn lines are used to rebuild tables, so every value keeps its row and column. Empty cells are written as `(blank)`. The text is cut at headings, into chunks of at most about 1,200 characters, so a clause is not buried under its neighbours. Every piece of a long table repeats its caption and header, and each chunk remembers which page each part came from. Embeddings are computed inside the API container.

**Answering a question.**

1. A follow-up ("and in 2024?") is rewritten as a standalone question.
2. Vector search and BM25 keyword search run over the user's current documents, once with the user's words and once with formal terms a small model suggests ("money back" also searches for "refund"). If that suggestion fails, the first search stands alone. The best passages go to the model: up to 20, within a fixed total length.
3. The model returns statements, each with a word-for-word quote.
4. Each statement has to survive three checks, or it is withheld:
   - the quote really is in the passage (code)
   - every number in the statement appears in its sources (code)
   - a second model, shown only the statement and its sources, agrees that they support it
5. A statement the second model rejects gets one rewrite from its own sources, then faces the same checks again.
6. If nothing survives, the user is told no reliable answer was found and is shown the closest passages.

## What users asked for, and what the app does

| They said | What happens |
|---|---|
| "A wrong answer is worse than no answer" | The three checks above. If the second check can't run, no answer is shown. Questions that need a whole document ("list every…", "how many…") carry a warning that excerpts may miss something. |
| "I need to see where each answer came from" | Every statement links to the highlighted passage, next to the original PDF page. |
| "Nobody else should ever see them" | Queries filter by user, and Postgres row-level security enforces it again. If a query forgets the filter, it returns nothing. |
| "I can't have answers coming from the old one" | The old version stops being searchable the moment its replacement is uploaded, before the new one has been read. Past answers that cited it are marked out of date. If a likely new version is uploaded as a separate file, the app asks. |
| "Long PDFs full of tables" | Table rebuilding, described above. |
| "Written by other people" | Document text reaches the model only as JSON data. The model has no tools, and document text is never rendered as HTML or links, so an injected instruction has nothing to act with. Suspicious text is flagged on upload, and a sentence that gives orders to an AI is never accepted as evidence. |
| "When I delete something, I expect it to be gone" | One transaction removes the file, its text, its embeddings and every answer the model wrote after reading any part of it, cited or not. |

## Decisions and trade-offs

- **Checked answers instead of streamed ones.** Streaming would feel faster, but would show statements before they are checked. The app shows its progress instead.
- **Rewrite once, rather than relax the check.** The second model often rejected statements that were right but loosely worded, such as "you must" where a contract says "you may". Making it more lenient would also let real errors through, so the statement is reworded and checked again. This costs two more model calls when it happens.
- **Withholding can hide correct statements.** The number check rejects totals the model worked out itself, for example. I prefer that failure to the opposite one.
- **Groq rather than Gemini's free tier.** Google's terms for its unpaid tier allow human review of inputs and ask you not to submit confidential information. Groq says it does not retain inference data by default, though it may log requests for up to 30 days when investigating errors or abuse. You can opt out in its Data Controls. Any OpenAI-compatible endpoint that supports JSON schema output can be set in `.env`.
- **Embeddings run locally.** Indexing sends nothing to a third party and needs no second key. The cost is speed: a dense 136-page PDF took roughly a minute and a half on a laptop. Progress is shown.
- **Files are stored in Postgres.** Object storage would scale better, but deletion would then span two systems and could half-fail.
- **No approximate vector index.** Search always covers one user's chunks, where an exact scan is fast and never misses a match because of filtering.
- **BM25 written in SQL.** Postgres's built-in ranking ignores how rare a word is. In a 4,000-row contract table, the built-in ranking found the right row for 16 of 20 questions. BM25 found all 20.

## What I left out, and why

- **OCR for scanned pages.** A misread digit would pass every later check, because the check would compare against the misread text. Scanned files are refused with an explanation, and scanned pages inside a readable file are listed as a warning.
- **Email verification and password reset.** They need an email provider. They are the first things to add before a public launch.
- **Sharing and teams.** One owner per document keeps the privacy rule simple enough to enforce in the database.
- **Arithmetic across rows.** The model is told not to calculate.
- **Excel and PowerPoint files, and keeping old versions to browse.**

## Biggest risks

1. **A wrong answer that passes every check.** The second check is also a model, and both could misread the same clause. This is why the source sits one click away.
2. **The answer is in the document but search misses it.** The app then says it found nothing, or gives an answer that leaves a clause out. Everyday words for formal clauses are the usual cause. On GitHub's Terms of Service with its plain-language summaries removed, the right section reached the model for 24 of 26 everyday questions, up from 21 before formal terms were added to the search. "Can I sell my account?" still misses "Non-Assignability".
3. **Table reading fails on an unusual layout.** Borderless tables with irregular spacing are the weak spot. The source panel shows how the app read the table beside the original page, so a mismatch can be seen.
4. **Excerpts leave the server.** To write an answer, the relevant passages go to Groq. The upload panel says so. Customers with strict requirements would need a self-hosted model.
5. **Free-tier limits.** Expect about one question a minute before Groq makes the app wait. It retries for up to 35 seconds, then says how long is left. Heavy use can also exhaust the daily allowance, after which waits are much longer. Real use needs a paid plan.
6. **Deletion and storage internals.** Deleted rows can stay in Postgres's files until it reuses the space, and would stay in backups. A production launch needs a stated backup retention period.

Known limits: the API runs as a single process (sign-in throttling and the upload queue live in memory, although interrupted uploads resume after a restart), and files are read one at a time.

## Tests

```
docker compose -f docker-compose.test.yml up -d --wait
cd api
npm install
npm test
```

The tests use a real database, real parsing and the real embedding model. Only the language model is replaced, so it can be made to lie on purpose. Two extra tools:

- `npm run eval` asks the running app 12 questions with the real model and scores them. Half are traps where the right behaviour is to decline or warn.
- `npm run inspect -- file.pdf` prints exactly what the app understood from a file.

`AI_SETUP.md` covers how AI was used to build this.
