const axios = require('axios');
const questions = require('./questions.json');

// Point this at your n8n webhook for the Kahoot agent
const WEBHOOK_URL = 'http://localhost:5678/webhook/kahoot-bot';

const LETTERS = ['A', 'B', 'C', 'D'];

function indexToLetter(idx) {
  return LETTERS[idx] ?? null;
}

function extractAnswerLetter(rawResponse) {
  if (!rawResponse || typeof rawResponse !== 'object') return null;

  // Unwrap n8n-style { output: { ... } }
  let payload = rawResponse;
  if (payload.output && typeof payload.output === 'object') {
    payload = payload.output;
  }

  if (payload.answerIndex !== undefined && payload.answerIndex !== null) {
    return indexToLetter(Number(payload.answerIndex));
  }

  const candidate = payload.answerLetter ?? payload.answer;
  if (!candidate) return null;

  const match = String(candidate).trim().match(/^[A-D]/i);
  return match ? match[0].toUpperCase() : null;
}

async function testQuestion(q) {
  try {
    const body = {
      question: q.question,
      options: q.options,
      shapes: q.shapes,
      timeRemaining: q.timeRemaining
    };

    const response = await axios.post(WEBHOOK_URL, body, {
      timeout: (q.timeRemaining - 1) * 1000
    });

    const predicted = extractAnswerLetter(response.data);
    const isCorrect = predicted === q.correctAnswer;

    return {
      id: q.id,
      question: q.question,
      expected: q.correctAnswer,
      predicted,
      isCorrect
    };
  } catch (error) {
    return {
      id: q.id,
      question: q.question,
      expected: q.correctAnswer,
      predicted: null,
      isCorrect: false,
      error: error.message
    };
  }
}

async function main() {
  console.log('Running parallel tests for Kahoot agent...\n');

  const promises = questions.map((q) => testQuestion(q));
  const results = await Promise.all(promises);

  let correct = 0;

  for (const r of results) {
    if (r.isCorrect) correct += 1;

    const status = r.isCorrect ? '✅ CORRECT' : '❌ WRONG';
    const predicted = r.predicted ?? 'null';

    console.log(`[Q${r.id}] ${status}`);
    console.log(`  Expected: ${r.expected}`);
    console.log(`  Got     : ${predicted}`);
    if (r.error) {
      console.log(`  Error   : ${r.error}`);
    }
    console.log('');
  }

  console.log('Summary');
  console.log('-------');
  console.log(`Correct: ${correct}/${results.length}`);
}

main().catch((err) => {
  console.error('Unexpected error running tests:', err);
  process.exit(1);
});


