const axios = require('axios');
const questions = require('./questions.json');

// Point this at your n8n webhook for the Kahoot agent
const WEBHOOK_URL = 'http://localhost:5678/webhook/kahoot-bot';

// Batch configuration
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 10000;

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  console.log('Running tests for Kahoot agent in batches...\n');

  const allResults = [];

  for (let i = 0; i < questions.length; i += BATCH_SIZE) {
    const batch = questions.slice(i, i + BATCH_SIZE);
    const batchNumber = Math.floor(i / BATCH_SIZE) + 1;

    console.log(`--- Batch ${batchNumber} (questions ${batch[0].id}–${batch[batch.length - 1].id}) ---`);

    const batchPromises = batch.map((q) => testQuestion(q));
    const batchResults = await Promise.all(batchPromises);

    allResults.push(...batchResults);

    for (const r of batchResults) {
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

    if (i + BATCH_SIZE < questions.length) {
      console.log(`Waiting ${BATCH_DELAY_MS}ms before next batch...\n`);
      await sleep(BATCH_DELAY_MS);
    }
  }

  const correct = allResults.filter((r) => r.isCorrect).length;

  console.log('Summary');
  console.log('-------');
  console.log(`Correct: ${correct}/${allResults.length}`);
}

main().catch((err) => {
  console.error('Unexpected error running tests:', err);
  process.exit(1);
});


