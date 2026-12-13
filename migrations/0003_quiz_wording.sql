-- Wording fix for one quiz answer choice (replaces the banned word "free").
-- Only changes the text of a wrong answer; the correct answer and its position stay the same.
-- Safe to run more than once: a second run finds nothing to replace.
--
-- Apply locally first:
--   npm run db:migrate:quiz-wording:local
-- Remote (production) only after the Founder & CEO approves:
--   npm run db:migrate:quiz-wording:remote

UPDATE "QuizQuestion"
SET "choices" = REPLACE("choices", 'Just do it for free to keep them happy', 'Just do the extra work unpaid to keep them happy')
WHERE "choices" LIKE '%Just do it for free to keep them happy%';
