// Creates the default admin, a demo candidate and a sample two-assessment exam.
// Idempotent: existing users / the sample exam are left untouched.
import bcrypt from 'bcryptjs';
import { db } from './db.js';

const now = Date.now();

function ensureUser(name, email, password, role) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return existing.id;
  return Number(
    db.prepare('INSERT INTO users (name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, bcrypt.hashSync(password, 10), role, now).lastInsertRowid,
  );
}

const mcq = (prompt, options, correct_index, points = 1) => ({ type: 'mcq', prompt, options, correct_index, points });
const coding = (prompt, function_name, starter_code, test_cases, points = 5) => ({
  type: 'coding', prompt, function_name, starter_code, test_cases, points, language: 'javascript',
});

const SAMPLE = {
  title: 'Sample Technical Assessment',
  description: 'Two-part assessment: aptitude & JavaScript fundamentals, then problem solving. 45 minute break in between.',
  assessments: [
    {
      title: 'Assessment 1 — Fundamentals',
      duration: 30,
      questions: [
        mcq('What is the time complexity of binary search on a sorted array of n elements?', ['O(n)', 'O(log n)', 'O(n log n)', 'O(1)'], 1),
        mcq('Which HTTP status code means "Not Found"?', ['200', '301', '404', '500'], 2),
        mcq('What does `typeof null` return in JavaScript?', ['"null"', '"undefined"', '"object"', '"number"'], 2),
        mcq('Which data structure works on a First-In-First-Out basis?', ['Stack', 'Queue', 'Tree', 'Graph'], 1),
        coding(
          'Write a function `sumArray(nums)` that returns the sum of all numbers in the array. An empty array returns 0.',
          'sumArray',
          'function sumArray(nums) {\n  // your code here\n}\n',
          [
            { args: [[1, 2, 3]], expected: 6, hidden: false },
            { args: [[]], expected: 0, hidden: false },
            { args: [[-5, 10, 2.5]], expected: 7.5, hidden: true },
            { args: [[100]], expected: 100, hidden: true },
          ],
        ),
      ],
    },
    {
      title: 'Assessment 2 — Problem Solving',
      duration: 30,
      questions: [
        mcq('Which SQL clause filters rows after grouping?', ['WHERE', 'HAVING', 'ORDER BY', 'LIMIT'], 1),
        mcq('What is the output of `[1, 2, 3].map(x => x * 2)`?', ['[1, 2, 3]', '[2, 4, 6]', '6', '[1, 4, 9]'], 1),
        mcq('Which of these is NOT a JavaScript primitive type?', ['string', 'boolean', 'array', 'symbol'], 2),
        coding(
          'Write a function `isPalindrome(s)` that returns true if the string reads the same forwards and backwards, ignoring case and non-alphanumeric characters.',
          'isPalindrome',
          'function isPalindrome(s) {\n  // your code here\n}\n',
          [
            { args: ['racecar'], expected: true, hidden: false },
            { args: ['hello'], expected: false, hidden: false },
            { args: ['A man, a plan, a canal: Panama'], expected: true, hidden: true },
            { args: [''], expected: true, hidden: true },
          ],
        ),
        coding(
          'Write a function `fizzBuzz(n)` that returns an array of strings from 1 to n where multiples of 3 are "Fizz", multiples of 5 are "Buzz", and multiples of both are "FizzBuzz".',
          'fizzBuzz',
          'function fizzBuzz(n) {\n  // your code here\n}\n',
          [
            { args: [5], expected: ['1', '2', 'Fizz', '4', 'Buzz'], hidden: false },
            { args: [15], expected: ['1', '2', 'Fizz', '4', 'Buzz', 'Fizz', '7', '8', 'Fizz', 'Buzz', '11', 'Fizz', '13', '14', 'FizzBuzz'], hidden: true },
          ],
        ),
      ],
    },
  ],
};

const seed = db.transaction(() => {
  ensureUser('Administrator', 'admin@exam.local', 'admin123', 'admin');
  const candidateId = ensureUser('Demo Candidate', 'candidate@exam.local', 'candidate123', 'candidate');

  let exam = db.prepare('SELECT id FROM exams WHERE title = ?').get(SAMPLE.title);
  if (!exam) {
    const examId = Number(
      db.prepare('INSERT INTO exams (title, description, break_minutes, created_at) VALUES (?, ?, 45, ?)')
        .run(SAMPLE.title, SAMPLE.description, now).lastInsertRowid,
    );
    SAMPLE.assessments.forEach((a, i) => {
      const aid = Number(
        db.prepare('INSERT INTO assessments (exam_id, position, title, duration_minutes) VALUES (?, ?, ?, ?)')
          .run(examId, i + 1, a.title, a.duration).lastInsertRowid,
      );
      a.questions.forEach((q, qi) => {
        db.prepare(`
          INSERT INTO questions (assessment_id, position, type, prompt, points, options, correct_index, language, starter_code, function_name, test_cases)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          aid, qi + 1, q.type, q.prompt, q.points,
          q.options ? JSON.stringify(q.options) : null, q.correct_index ?? null,
          q.language ?? null, q.starter_code ?? null, q.function_name ?? null,
          q.test_cases ? JSON.stringify(q.test_cases) : null,
        );
      });
    });
    exam = { id: examId };
  }
  db.prepare('INSERT OR IGNORE INTO sessions (exam_id, user_id, created_at) VALUES (?, ?, ?)').run(exam.id, candidateId, now);
});

seed();
console.log('Seeded. Admin: admin@exam.local / admin123 | Candidate: candidate@exam.local / candidate123');
