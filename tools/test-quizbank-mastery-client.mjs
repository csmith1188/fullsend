// Smoke test: QuizBank mastery issue/grade client + local vs mastery session prep.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.QUIZBANK_URL = 'https://quizbank.example.test';
process.env.API_KEY = 'teacher-api-key-for-tests';
process.env.SESSION_SECRET = 'test-session-secret-for-unit';

const quizbank = require('../lib/quizbank-client');

function mockFetchSequence(handlers) {
  let i = 0;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const idx = i++;
    calls.push({ url: String(url), init });
    const handler = handlers[idx];
    if (!handler) throw new Error(`Unexpected fetch #${idx + 1}: ${url}`);
    return handler(url, init);
  };
  return calls;
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        if (String(name).toLowerCase() === 'content-type') return 'application/json';
        return null;
      },
    },
    json: async () => body,
  };
}

async function testIssueAndGradeUsesApiHeaderAndChosenAnswer() {
  const calls = mockFetchSequence([
    async (_url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.api, 'teacher-api-key-for-tests');
      assert.equal(init.headers.API, undefined, 'must not double API/api headers');
      const body = JSON.parse(init.body);
      assert.equal(body.student, 42);
      assert.equal(body.count, 1);
      assert.equal(body.sourceApp, 'fullsend');
      assert.equal(body.class, '11');
      return jsonResponse(201, {
        attemptId: 99,
        scope: { level: 'class', formbarClassId: 11 },
        questions: [
          {
            id: 7,
            prompt: 'What is 2+2?',
            answers: ['3', '4', '5', '22'],
            hierarchy: { task: { id: 1, name: 'Math' } },
          },
        ],
      });
    },
    async (_url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.api, 'teacher-api-key-for-tests');
      const body = JSON.parse(init.body);
      assert.equal(body.attemptId, 99);
      assert.equal(body.student, 42);
      assert.equal(body.chosenAnswer, '4');
      return jsonResponse(200, {
        attemptId: 99,
        correct: true,
        correctAnswer: '4',
        correctIndex: 1,
        taskMastery: { before: 0.2, after: 0.3 },
        results: [{ questionId: 7, correct: true }],
      });
    },
  ]);

  const issued = await quizbank.issueStudentMasteryAttempt({
    formbarId: 42,
    classId: '11',
    count: 1,
  });
  assert.equal(issued.attemptId, 99);
  assert.equal(issued.questions.length, 1);
  assert.equal(issued.questions[0].answers.includes('4'), true);
  assert.equal(issued.questions[0].correctIndex, undefined);

  const graded = await quizbank.gradeStudentMasteryAnswer({
    formbarId: 42,
    attemptId: 99,
    chosenAnswer: '4',
  });
  assert.equal(graded.correct, true);
  assert.equal(graded.correctAnswer, '4');
  assert.equal(graded.taskMastery.after, 0.3);
  assert.equal(calls.length, 2);
  console.log('[PASS] issue + grade mastery attempt (api header + chosenAnswer)');
}

async function testIssueBatchCreatesOneAttemptPerQuestion() {
  mockFetchSequence([
    async () => jsonResponse(201, {
      attemptId: 1,
      scope: { level: 'class' },
      questions: [{ id: 1, prompt: 'Q1', answers: ['A', 'B'] }],
    }),
    async () => jsonResponse(201, {
      attemptId: 2,
      scope: { level: 'class' },
      questions: [{ id: 2, prompt: 'Q2', answers: ['C', 'D'] }],
    }),
  ]);

  const batch = await quizbank.issueStudentMasteryAttempts({
    formbarId: 42,
    classId: 11,
    count: 2,
  });
  assert.equal(batch.source, 'mastery');
  assert.equal(batch.questions.length, 2);
  assert.equal(batch.questions[0].attemptId, 1);
  assert.equal(batch.questions[1].attemptId, 2);
  console.log('[PASS] issueStudentMasteryAttempts creates one attempt per question');
}

async function testOverridePathIsLocalSource() {
  mockFetchSequence([
    async () => jsonResponse(200, {
      prompt: 'Override Q',
      answers: [
        { text: 'Wrong', correct: false },
        { text: 'Right', correct: true },
      ],
    }),
  ]);

  const result = await quizbank.fetchQuestionsFromOverrideUrl({
    url: 'https://quizbank.example.test/api/course/1?pick=1',
    count: 1,
  });
  assert.equal(result.source, 'local');
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].correctIndex, 1);
  console.log('[PASS] override URL remains local-graded source');
}

async function testAlreadyGradedMapsTo409() {
  mockFetchSequence([
    async () => jsonResponse(409, { error: 'Attempt has already been graded' }),
  ]);
  await assert.rejects(
    () => quizbank.gradeStudentMasteryAnswer({
      formbarId: 42,
      attemptId: 5,
      chosenAnswer: 'A',
    }),
    (err) => err.code === 'MASTERY_ATTEMPT_ALREADY_GRADED' && err.status === 409
  );
  console.log('[PASS] already-graded attempt maps to 409');
}

async function main() {
  await testIssueAndGradeUsesApiHeaderAndChosenAnswer();
  await testIssueBatchCreatesOneAttemptPerQuestion();
  await testOverridePathIsLocalSource();
  await testAlreadyGradedMapsTo409();
  console.log('\nAll QuizBank mastery client tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
