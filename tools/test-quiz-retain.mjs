import {
  getUnansweredSessionQuestions,
  sessionHasUnansweredQuestion,
  stashUnansweredQuizQuestions,
  takeHeldQuizQuestions,
  pendingGarageActionsEqual,
} from '../lib/quiz-session.js';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEq(got, expected, label) {
  if (got !== expected) {
    throw new Error(`${label}\n exp: ${JSON.stringify(expected)}\n got: ${JSON.stringify(got)}`);
  }
}

const q1 = { attemptId: 11, prompt: 'A', choices: ['1', '2'] };
const q2 = { attemptId: 22, prompt: 'B', choices: ['3', '4'] };
const q3 = { attemptId: 33, prompt: 'C', choices: ['5', '6'] };

const session = { questions: [q1, q2, q3], currentIndex: 1 };
assertEq(getUnansweredSessionQuestions(session).length, 2, 'unanswered from index 1');
assert(sessionHasUnansweredQuestion(session), 'has unanswered');
assert(!sessionHasUnansweredQuestion({ questions: [q1], currentIndex: 1 }), 'past end is answered');

const req = { session: {} };
stashUnansweredQuizQuestions(req, session);
assertEq(req.session.heldQuizQuestions.length, 2, 'stashed remaining');
assertEq(req.session.heldQuizQuestions[0].attemptId, 22, 'first held is current');

const taken = takeHeldQuizQuestions(req, 1);
assertEq(taken.length, 1, 'take one');
assertEq(taken[0].attemptId, 22, 'taken is first held');
assertEq(req.session.heldQuizQuestions.length, 1, 'one left in hold');
assertEq(req.session.heldQuizQuestions[0].attemptId, 33, 'remaining held');

assert(
  pendingGarageActionsEqual(
    { action: 'install', buildId: 'b1', slotKey: 'engine', partUid: 'p1' },
    { action: 'install', buildId: 'b1', slotKey: 'engine', partUid: 'p1' }
  ),
  'same pending action'
);
assert(
  !pendingGarageActionsEqual(
    { action: 'install', buildId: 'b1', slotKey: 'engine', partUid: 'p1' },
    { action: 'repair', buildId: 'b1', slotKey: 'engine', partUid: 'p1' }
  ),
  'different action'
);

console.log('quiz retain helpers passed');
