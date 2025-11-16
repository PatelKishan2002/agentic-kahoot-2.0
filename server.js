const puppeteer = require('puppeteer');
const axios = require('axios');
const readline = require('readline');

// Configuration
let n8nWebhookUrl = 'http://localhost:5678/webhook-test/kahoot-bot';
let lastQuestionHash = null;

// Create readline interface for user input
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

// Prompt user for input
function prompt(question) {
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      resolve(answer);
    });
  });
}

// Extract question data from DOM
async function extractQuestionFromDOM(page) {
  try {
    const questionData = await page.evaluate(() => {
      // Extract question text
      const questionElement = document.querySelector('[data-functional-selector="block-title"]');
      const question = questionElement ? questionElement.textContent.trim() : null;

      // Extract timer
      const timerElement = document.querySelector('[data-functional-selector="question-countdown__count"]');
      const timeRemaining = timerElement ? parseInt(timerElement.textContent.trim()) : null;

      // Extract all answer options
      const options = [];
      const shapes = [];
      
      // Get all answer buttons (answer-0, answer-1, answer-2, answer-3)
      for (let i = 0; i < 4; i++) {
        const answerButton = document.querySelector(`[data-functional-selector="answer-${i}"]`);
        if (answerButton) {
          // Get the option text
          const textElement = answerButton.querySelector(`[data-functional-selector="question-choice-text-${i}"]`);
          const optionText = textElement ? textElement.textContent.trim() : '';
          
          // Determine shape based on SVG path
          let shape = 'unknown';
          const svg = answerButton.querySelector('svg');
          if (svg) {
            const path = svg.querySelector('path');
            if (path) {
              const pathData = path.getAttribute('d');
              // Triangle (Red)
              if (pathData.includes('L5,24.559972') || pathData.includes('24.559972')) {
                shape = 'triangle';
              }
              // Diamond (Blue)
              else if (pathData.includes('L16,4 L28,16') || pathData.includes('16.0038341')) {
                shape = 'diamond';
              }
              // Circle (Yellow)
              else if (pathData.includes('C9.92486775,27') || pathData.includes('9.92486775')) {
                shape = 'circle';
              }
              // Square (Green)
              else if (pathData.includes('L25,7 L25,25 L7,25')) {
                shape = 'square';
              }
            }
          }
          
          options.push(optionText);
          shapes.push(shape);
        }
      }

      // Check if we have valid question data
      const hasQuestion = question && options.length > 0 && timeRemaining !== null;

      return {
        hasQuestion,
        question,
        options,
        shapes,
        timeRemaining,
        timestamp: Date.now()
      };
    });

    return questionData;
  } catch (error) {
    return { hasQuestion: false };
  }
}

// Send question to n8n and get answer
async function getAnswerFromN8n(questionData) {
  try {
    console.log('Sending to n8n...');

    // Label options as A, B, C, D for the agent
    const letters = ['A', 'B', 'C', 'D'];
    const labeledOptions = questionData.options.map((opt, idx) => {
      const letter = letters[idx] || String(idx);
      return `${letter}. ${opt}`;
    });
    
    const response = await axios.post(n8nWebhookUrl, {
      question: questionData.question,
      options: labeledOptions,
      shapes: questionData.shapes,
      timeRemaining: questionData.timeRemaining
    }, {
      timeout: (questionData.timeRemaining - 1) * 1000 // Leave 1 second buffer
    });

    console.log('Received answer:', response.data);

    // Normalise common n8n/agent response shapes
    let payload = response.data;
    if (payload && typeof payload === 'object' && payload.output) {
      payload = payload.output;
    }

    return payload;
  } catch (error) {
    console.error('Error from n8n:', error.message);
    return null;
  }
}

// Click the answer
async function clickAnswer(page, answerData, questionData) {
  try {
    let answerIndex = null;

    // Determine answer index from various formats
    if (answerData.answerIndex !== undefined) {
      answerIndex = answerData.answerIndex;
    } else if (answerData.answerLetter || answerData.answer) {
      // Support simple A/B/C/D style answers from the agent
      let raw = (answerData.answerLetter || answerData.answer).toString().trim();
      // Accept values like "B" or "B. Some text"
      const match = raw.match(/^[A-D]/i);
      if (match) {
        const letter = match[0].toUpperCase();
        const map = { A: 0, B: 1, C: 2, D: 3 };
        if (letter in map) {
          answerIndex = map[letter];
        }
      }
    } else if (answerData.answerShape) {
      answerIndex = questionData.shapes.indexOf(answerData.answerShape.toLowerCase());
    } else if (answerData.answerText) {
      answerIndex = questionData.options.indexOf(answerData.answerText);
    }

    if (answerIndex === -1 || answerIndex === null) {
      console.error('Could not determine answer index');
      return false;
    }

    console.log(`Clicking answer ${answerIndex}: "${questionData.options[answerIndex]}" (${questionData.shapes[answerIndex]})`);

    const selector = `[data-functional-selector="answer-${answerIndex}"]`;

    try {
      // Prefer a real Puppeteer click to simulate user interaction
      await page.waitForSelector(selector, { timeout: 2000 });
      await page.click(selector, { delay: 50 });
      console.log('Answer clicked via Puppeteer!\n');
      return true;
    } catch {
      // Fallback to DOM click inside the page if Puppeteer click fails
      const clicked = await page.evaluate((sel) => {
        const button = document.querySelector(sel);
        if (button) {
          button.click();
          return true;
        }
        return false;
      }, selector);

      if (clicked) {
        console.log('Answer clicked via DOM!\n');
        return true;
      } else {
        console.error('Button not found\n');
        return false;
      }
    }
  } catch (error) {
    console.error('Click error:', error.message);
    return false;
  }
}

// Monitor for questions
async function monitorQuestions(page) {
  console.log('\nMonitoring for questions (Press Ctrl+C to stop)...\n');

  while (true) {
    try {
      const questionData = await extractQuestionFromDOM(page);

      if (questionData.hasQuestion) {
        // Check if this is a new question
        const questionHash = questionData.question + questionData.options.join('|');
        
        if (questionHash !== lastQuestionHash) {
          lastQuestionHash = questionHash;
          
          console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
          console.log('NEW QUESTION DETECTED!');
          console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
          console.log(`Question: ${questionData.question}`);
          console.log(`Time: ${questionData.timeRemaining}s`);
          console.log('\nOptions:');
          questionData.options.forEach((opt, idx) => {
            const letters = ['A', 'B', 'C', 'D'];
            const letter = letters[idx] || idx;
            console.log(`   ${letter}. [${questionData.shapes[idx]}] ${opt}`);
          });
          console.log('');

          // Get answer from n8n
          const answerData = await getAnswerFromN8n(questionData);
          
          if (answerData) {
            // Click the answer
            await clickAnswer(page, answerData, questionData);
          } else {
            console.error('No answer received from n8n\n');
          }
        }
      }

      
      await new Promise(resolve => setTimeout(resolve, 200));
    } catch (error) {
      // Silently continue on errors
    }
  }
}

// Main function
async function main() {
  console.log('╔══════════════════════════════════════════╗');
  console.log('║   🎮 Kahoot Auto-Answer Bot             ║');
  console.log('╚══════════════════════════════════════════╝\n');

  // Use predefined values instead of prompting every run
  const pin = '2038990';
  const nickname = 'dhruv';
  n8nWebhookUrl = 'http://localhost:5678/webhook/kahoot-bot';

  console.log('\n🚀 Starting browser...\n');

  // Launch browser
  const browser = await puppeteer.launch({
    headless: false,
    args: ['--start-maximized', '--no-sandbox'],
    defaultViewport: null
  });

  const page = await browser.newPage();

  try {
    // Step 1: Navigate to Kahoot
    console.log('🌐 Navigating to Kahoot.it...');
    await page.goto('https://kahoot.it', { waitUntil: 'networkidle2' });

    // Step 2: Enter PIN
    console.log('🔢 Entering PIN...');
    await page.waitForSelector('input[data-functional-selector="game-pin-input"]', { timeout: 10000 });
    await page.type('input[data-functional-selector="game-pin-input"]', pin);
    await page.click('button[data-functional-selector="join-game-pin"]');

    // Step 3: Enter Nickname
    console.log('👤 Entering Nickname...');
    await page.waitForSelector('input[data-functional-selector="username-input"]', { timeout: 10000 });
    await page.type('input[data-functional-selector="username-input"]', nickname);
    await page.click('button[data-functional-selector="join-button-username"]');

    console.log('✅ Joined Kahoot successfully!');
    console.log('⏳ Waiting for game to start...\n');

    // Wait a moment for lobby
    await page.waitForTimeout(2000);

    // Step 4: Start monitoring
    await monitorQuestions(page);

  } catch (error) {
    console.error('\n❌ Error:', error.message);
  } finally {
    console.log('\n👋 Closing browser...');
    await browser.close();
    rl.close();
  }
}

// Handle Ctrl+C
process.on('SIGINT', async () => {
  console.log('\n\n👋 Stopping...');
  process.exit(0);
});

// Run the bot
main().catch(console.error);