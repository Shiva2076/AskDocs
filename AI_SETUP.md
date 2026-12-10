# How AI was used

Built with Claude Code (Claude Opus 5.5), which wrote the code, tests and first draft of the docs. The project rules it works under are in [CLAUDE.md](CLAUDE.md). They were written down at the end of the first build from what had gone wrong and what must not break.

## Main prompts

1. The take-home brief, given as a PDF.
2. Provider: "I think we need to use a free one, so Gemini or Groq, what do you think?" Claude compared both providers' current data terms and recommended Groq, because Gemini's unpaid tier allows human review of inputs.
3. Delivery: one Docker command rather than a hosted URL.

## One place the AI was wrong

**What happened.** The PDF reader removes page headers and footers that repeat on most pages. Claude's first version compared them with digits masked, so "Page 3" and "Page 4" would match. In a contract table where references wrap onto two lines ("C-" then "110"), the "110" near the bottom of a page looked exactly like a page number. It was deleted without any error. Contract C-110 became "C-".

**Why it mattered.** Nothing later could catch it. The quote check compares an answer with the extracted text, and the extracted text was already wrong.

**How it was caught.** All ten parser tests passed, because they used neat, made-up tables. The bug appeared only after printing a messy report to PDF from a real browser and reading the extracted text line by line. Three of the 70 references were cut short.

**The fix.** A header or footer must now stand apart from the body text by a clear gap. The browser-printed report is a permanent test that checks all 70 rows, and a separate test covers this exact case.

## A second one, found by using the app

**What happened.** Asked "How much notice do I have to give?" about a real 25-page employment contract, the app said the documents had no answer. The contract had one.

**The cause.** Word had drawn a few bullet dots slightly larger than the text, and the parser took one list item for a heading. The resignation clause was filed under it, ranked ninth in search, and only eight passages went to the model. All 44 tests passed at the time.

**The fix.** Bulleted lines are never headings, text is split at every real heading, and the passage limit is by length instead of a fixed eight. On 20 questions written with the right clause known in advance, the clause reached the model for 18, up from 16.

**What that exposed.** The second model then rejected correct statements, because the first had turned "you may resign" into "you must". Claude's first attempt, a stricter prompt, did not work: the same question was refused again. Rejected statements now get one rewrite and face every check again.

## Other mistakes caught along the way

- **An unchecked sentence.** Every statement was checked except the note saying what was missing. On the employment contract it claimed the notice period was not stated, when it was. The note may now only name a topic, and code rejects anything long or with a figure of its own.
- **Keyword ranking.** Postgres's built-in ranking let common words outweigh the one contract asked about. It was found by asking about single rows in a 4,000-row table, and replaced with BM25.
- **A wrong measurement.** Claude first reported that search found 8 of 15 rows. The stand-in model used for testing was misreporting. Measured properly, the old ranking found 16 of 20 and the new one 20 of 20.
- **Large uploads.** Next.js cuts proxied uploads at 10 MB, so a 20 MB file hung. It was found by uploading one.
- **False "out of date" labels.** Answers were marked stale when a document they had read but not cited was replaced. It was found while clicking through the app.
