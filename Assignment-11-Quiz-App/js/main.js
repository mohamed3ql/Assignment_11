/* ==========================================================================
   QuizMaster - a trivia quiz app written with OOP JavaScript
   Questions come from the Open Trivia DB API (https://opentdb.com/).
   No API key is needed and none is stored in this project.
   ========================================================================== */

const CONFIG = {
  apiBase: "https://opentdb.com",
  timePerQuestion: 15,
  revealDelay: 1500,
  minRounds: 5,
  maxRounds: 20
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const decodeHtml = (function () {
  const box = document.createElement("textarea");
  return function (value) {
    if (typeof value !== "string") return "";
    box.innerHTML = value;
    return box.value;
  };
})();

function shuffle(list) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/* ------------------------------------------------------------------ */
/* Question - one trivia question and its answer state                 */
/* ------------------------------------------------------------------ */

class Question {
  constructor(raw, index) {
    this.index = index;
    this.category = decodeHtml(raw.category);
    this.type = raw.type;                       // "multiple" | "boolean"
    this.difficulty = raw.difficulty;
    this.text = decodeHtml(raw.question);
    this.correctAnswer = decodeHtml(raw.correct_answer);

    const wrong = (raw.incorrect_answers || []).map(decodeHtml);
    const ordered = this.type === "boolean"
      ? ["True", "False"]
      : shuffle([this.correctAnswer, ...wrong]);

    this.options = ordered;
    this.selected = null;
    this.timedOut = false;
    this.answered = false;
  }

  get isCorrect() {
    return this.answered && !this.timedOut && this.selected === this.correctAnswer;
  }

  get correctIndex() {
    return this.options.indexOf(this.correctAnswer);
  }

  answer(choice) {
    if (this.answered) return false;
    this.answered = true;
    this.selected = choice;
    return this.isCorrect;
  }

  expire() {
    if (this.answered) return;
    this.answered = true;
    this.timedOut = true;
    this.selected = null;
  }
}

/* ------------------------------------------------------------------ */
/* TriviaApi - all network access lives here                           */
/* ------------------------------------------------------------------ */

class TriviaApi {
  static async loadCategories() {
    const response = await fetch(`${CONFIG.apiBase}/api_category.php`);
    if (!response.ok) throw new Error("Category list failed");
    const data = await response.json();
    return (data.trivia_categories || []).map(function (item) {
      return { id: String(item.id), name: item.name };
    });
  }

  static async loadQuestions(settings) {
    const params = new URLSearchParams();
    params.set("amount", String(settings.amount));
    if (settings.category) params.set("category", settings.category);
    if (settings.difficulty) params.set("difficulty", settings.difficulty);
    if (settings.type) params.set("type", settings.type);

    const response = await fetch(`${CONFIG.apiBase}/api.php?${params.toString()}`);
    if (!response.ok) throw new Error("The trivia server did not answer. Try again in a moment.");

    const data = await response.json();
    const code = Number(data.response_code);

    if (code === 1) throw new Error("There are not enough questions for that combination. Try fewer rounds or another arena.");
    if (code === 2) throw new Error("The trivia server rejected those settings. Try different options.");
    if (code === 5) throw new Error("The trivia server is rate limiting us. Wait five seconds and press Start again.");
    if (code !== 0 || !Array.isArray(data.results) || data.results.length === 0) {
      throw new Error("No questions came back. Try different settings.");
    }

    return data.results.map(function (raw, i) { return new Question(raw, i); });
  }
}

/* ------------------------------------------------------------------ */
/* SoundEngine - short tones built with the Web Audio API (no files)   */
/* ------------------------------------------------------------------ */

class SoundEngine {
  constructor() {
    this.context = null;
    this.muted = false;
  }

  ensureContext() {
    if (this.muted) return null;
    if (!this.context) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.context = new AudioCtx();
    }
    if (this.context.state === "suspended") this.context.resume();
    return this.context;
  }

  tone(frequency, startAt, duration, type, gainValue) {
    const ctx = this.context;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || "sine";
    osc.frequency.setValueAtTime(frequency, ctx.currentTime + startAt);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime + startAt);
    gain.gain.exponentialRampToValueAtTime(gainValue || 0.18, ctx.currentTime + startAt + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startAt + duration);
    osc.connect(gain).connect(ctx.destination);
    osc.start(ctx.currentTime + startAt);
    osc.stop(ctx.currentTime + startAt + duration + 0.05);
  }

  playCorrect() {
    if (!this.ensureContext()) return;
    this.tone(660, 0, 0.12, "triangle", 0.2);
    this.tone(880, 0.11, 0.16, "triangle", 0.2);
    this.tone(1320, 0.24, 0.2, "triangle", 0.16);
  }

  playWrong() {
    if (!this.ensureContext()) return;
    this.tone(300, 0, 0.18, "sawtooth", 0.14);
    this.tone(180, 0.14, 0.3, "sawtooth", 0.12);
  }

  playTick() {
    if (!this.ensureContext()) return;
    this.tone(1200, 0, 0.05, "square", 0.05);
  }

  playFinish() {
    if (!this.ensureContext()) return;
    [523, 659, 784, 1046].forEach((note, i) => {
      this.tone(note, i * 0.12, 0.22, "triangle", 0.18);
    });
  }
}

/* ------------------------------------------------------------------ */
/* QuestionTimer - one countdown per question, built on setInterval    */
/* ------------------------------------------------------------------ */

class QuestionTimer {
  constructor(seconds, onTick, onExpire) {
    this.total = seconds;
    this.remaining = seconds;
    this.onTick = onTick;
    this.onExpire = onExpire;
    this.intervalId = null;
  }

  start() {
    this.stop();
    this.remaining = this.total;
    this.onTick(this.remaining, this.total);
    this.intervalId = setInterval(() => {
      this.remaining -= 1;
      this.onTick(this.remaining, this.total);
      if (this.remaining <= 0) {
        this.stop();
        this.onExpire();
      }
    }, 1000);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Quiz - the game state: questions, score, current position           */
/* ------------------------------------------------------------------ */

class Quiz {
  constructor(questions, playerName) {
    this.questions = questions;
    this.playerName = playerName || "Player";
    this.index = 0;
    this.score = 0;
    this.correctCount = 0;
    this.finished = false;
  }

  get total() { return this.questions.length; }
  get current() { return this.questions[this.index]; }
  get isLast() { return this.index === this.total - 1; }
  get wrongCount() { return this.total - this.correctCount; }
  get accuracy() { return this.total ? Math.round((this.correctCount / this.total) * 100) : 0; }

  submitAnswer(choice) {
    const question = this.current;
    const correct = question.answer(choice);
    if (correct) {
      this.score += 10;
      this.correctCount += 1;
    }
    return correct;
  }

  submitTimeout() {
    this.current.expire();
    return false;
  }

  advance() {
    if (this.isLast) {
      this.finished = true;
      return false;
    }
    this.index += 1;
    return true;
  }
}

/* ------------------------------------------------------------------ */
/* QuizUI - every DOM read and write lives here                        */
/* ------------------------------------------------------------------ */

class QuizUI {
  constructor() {
    this.el = {
      setupScreen: document.getElementById("setupScreen"),
      loadingScreen: document.getElementById("loadingScreen"),
      errorScreen: document.getElementById("errorScreen"),
      quizScreen: document.getElementById("quizScreen"),
      resultScreen: document.getElementById("resultScreen"),
      form: document.getElementById("setupForm"),
      playerName: document.getElementById("playerName"),
      category: document.getElementById("category"),
      difficulty: document.getElementById("difficulty"),
      type: document.getElementById("type"),
      amount: document.getElementById("amount"),
      loadingText: document.getElementById("loadingText"),
      errorText: document.getElementById("errorText"),
      backBtn: document.getElementById("backBtn"),
      againBtn: document.getElementById("againBtn"),
      roundLabel: document.getElementById("roundLabel"),
      progressBar: document.getElementById("progressBar"),
      progressFill: document.getElementById("progressFill"),
      chipCategory: document.getElementById("chipCategory"),
      chipDifficulty: document.getElementById("chipDifficulty"),
      chipTimer: document.getElementById("chipTimer"),
      chipIndex: document.getElementById("chipIndex"),
      questionText: document.getElementById("questionText"),
      timerFill: document.getElementById("timerFill"),
      answers: document.getElementById("answers"),
      scoreValue: document.getElementById("scoreValue"),
      correctValue: document.getElementById("correctValue"),
      playerLabel: document.getElementById("playerLabel"),
      resultTitle: document.getElementById("resultTitle"),
      finalScore: document.getElementById("finalScore"),
      finalTotal: document.getElementById("finalTotal"),
      finalAccuracy: document.getElementById("finalAccuracy"),
      finalCorrect: document.getElementById("finalCorrect"),
      finalWrong: document.getElementById("finalWrong"),
      review: document.getElementById("review")
    };

    this.sound = new SoundEngine();
    this.quiz = null;
    this.timer = null;
    this.locked = false;

    this.bindEvents();
  }

  bindEvents() {
    this.el.form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.startGame();
    });

    this.el.backBtn.addEventListener("click", () => this.show("setupScreen"));
    this.el.againBtn.addEventListener("click", () => this.show("setupScreen"));

    document.addEventListener("keydown", (event) => {
      if (!this.el.quizScreen.classList.contains("is-active")) return;
      const pressed = Number(event.key);
      if (!pressed || pressed < 1 || pressed > 4) return;
      const buttons = this.el.answers.querySelectorAll(".answer");
      const button = buttons[pressed - 1];
      if (button && !button.disabled) button.click();
    });

    this.loadCategories();
  }

  show(screenId) {
    ["setupScreen", "loadingScreen", "errorScreen", "quizScreen", "resultScreen"].forEach((id) => {
      this.el[id].classList.toggle("is-active", id === screenId);
    });
  }

  async loadCategories() {
    try {
      const categories = await TriviaApi.loadCategories();
      categories.forEach((cat) => {
        const option = document.createElement("option");
        option.value = cat.id;
        option.textContent = cat.name;
        this.el.category.appendChild(option);
      });
    } catch (error) {
      /* The arena list is a nice-to-have: random category still works. */
      console.warn("Categories unavailable:", error.message);
    }
  }

  readSettings() {
    const amount = Math.min(CONFIG.maxRounds, Math.max(CONFIG.minRounds, Number(this.el.amount.value) || 10));
    return {
      playerName: this.el.playerName.value.trim(),
      amount: amount,
      category: this.el.category.value,
      difficulty: this.el.difficulty.value,
      type: this.el.type.value
    };
  }

  async startGame() {
    const settings = this.readSettings();
    this.el.loadingText.textContent = "Talking to the trivia server...";
    this.show("loadingScreen");

    try {
      const questions = await TriviaApi.loadQuestions(settings);
      this.quiz = new Quiz(questions, settings.playerName);
      this.show("quizScreen");
      this.renderQuestion();
    } catch (error) {
      this.el.errorText.textContent = error.message || "Something went wrong.";
      this.show("errorScreen");
    }
  }

  renderQuestion() {
    const quiz = this.quiz;
    const question = quiz.current;

    this.locked = false;
    this.el.roundLabel.textContent = `Round ${quiz.index + 1}/${quiz.total}`;
    this.el.chipIndex.textContent = `${quiz.index + 1}/${quiz.total}`;
    this.el.chipCategory.textContent = question.category;
    this.el.chipDifficulty.textContent = question.difficulty.charAt(0).toUpperCase() + question.difficulty.slice(1);
    this.el.questionText.textContent = question.text;
    this.el.playerLabel.textContent = quiz.playerName;
    this.el.scoreValue.textContent = String(quiz.score);
    this.el.correctValue.textContent = String(quiz.correctCount);

    const percent = Math.round((quiz.index / quiz.total) * 100);
    this.el.progressFill.style.width = `${percent}%`;
    this.el.progressBar.setAttribute("aria-valuenow", String(percent));

    this.el.answers.innerHTML = "";
    question.options.forEach((option, i) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "answer";
      button.dataset.value = option;
      button.innerHTML = `<span class="answer-key">${i + 1}</span><span class="answer-text"></span>`;
      button.querySelector(".answer-text").textContent = option;
      button.addEventListener("click", () => this.handleAnswer(option));
      this.el.answers.appendChild(button);
    });

    this.startTimer();
  }

  startTimer() {
    if (this.timer) this.timer.stop();
    this.timer = new QuestionTimer(
      CONFIG.timePerQuestion,
      (remaining, total) => this.paintTimer(remaining, total),
      () => this.handleTimeout()
    );
    this.timer.start();
  }

  paintTimer(remaining, total) {
    const ratio = Math.max(0, remaining) / total;
    this.el.timerFill.style.width = `${ratio * 100}%`;
    this.el.timerFill.classList.toggle("is-low", remaining <= 5);
    this.el.chipTimer.textContent = `${Math.max(0, remaining)} s`;
    this.el.chipTimer.classList.toggle("is-urgent", remaining <= 5);
    if (remaining <= 3 && remaining > 0) this.sound.playTick();
  }

  handleAnswer(choice) {
    if (this.locked || !this.quiz || this.quiz.current.answered) return;
    this.locked = true;
    if (this.timer) this.timer.stop();

    const correct = this.quiz.submitAnswer(choice);
    if (correct) this.sound.playCorrect(); else this.sound.playWrong();

    this.reveal(choice);
    this.afterReveal();
  }

  handleTimeout() {
    if (this.locked || !this.quiz || this.quiz.current.answered) return;
    this.locked = true;
    this.quiz.submitTimeout();
    this.sound.playWrong();
    this.reveal(null);
    this.afterReveal();
  }

  reveal(choice) {
    const question = this.quiz.current;
    const buttons = this.el.answers.querySelectorAll(".answer");

    buttons.forEach((button) => {
      const value = button.dataset.value;
      button.disabled = true;
      if (value === question.correctAnswer) {
        button.classList.add("is-correct");
      } else if (choice !== null && value === choice) {
        button.classList.add("is-wrong");
      } else {
        button.classList.add("is-dimmed");
      }
    });

    this.el.scoreValue.textContent = String(this.quiz.score);
    this.el.correctValue.textContent = String(this.quiz.correctCount);
    this.el.chipTimer.classList.remove("is-urgent");
    this.el.chipTimer.textContent = question.timedOut ? "Time!" : "0 s";
  }

  afterReveal() {
    window.setTimeout(() => {
      const hasNext = this.quiz.advance();
      if (hasNext) {
        this.renderQuestion();
      } else {
        this.renderResult();
      }
    }, CONFIG.revealDelay);
  }

  renderResult() {
    const quiz = this.quiz;
    this.sound.playFinish();

    const ratio = quiz.correctCount / quiz.total;
    let title = "Keep practising!";
    if (ratio === 1) title = "Flawless run!";
    else if (ratio >= 0.8) title = "Brilliant work!";
    else if (ratio >= 0.5) title = "Solid game!";

    this.el.resultTitle.textContent = `${title} ${quiz.playerName}`;
    this.el.finalScore.textContent = String(quiz.score);
    this.el.finalTotal.textContent = String(quiz.total * 10);
    this.el.finalAccuracy.textContent = `${quiz.accuracy}%`;
    this.el.finalCorrect.textContent = String(quiz.correctCount);
    this.el.finalWrong.textContent = String(quiz.wrongCount);

    this.el.review.innerHTML = "";
    quiz.questions.forEach((question) => {
      const item = document.createElement("div");
      item.className = "review-item" + (question.isCorrect ? "" : " is-wrong");

      const title2 = document.createElement("p");
      title2.className = "review-q";
      title2.textContent = question.text;

      const answer = document.createElement("p");
      answer.className = "review-a";
      const given = question.timedOut ? "no answer (time out)" : question.selected;
      answer.textContent = question.isCorrect
        ? `You said: ${given}`
        : `You said: ${given} - correct: ${question.correctAnswer}`;

      item.appendChild(title2);
      item.appendChild(answer);
      this.el.review.appendChild(item);
    });

    this.show("resultScreen");
  }
}

document.addEventListener("DOMContentLoaded", function () {
  window.quizApp = new QuizUI();
});
