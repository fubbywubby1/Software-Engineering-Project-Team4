const path = require("node:path");

// The trained model folder (unzipped bias-model.zip) lives here and is kept out of Git.
const MODELS_DIR = process.env.MODELS_DIR || path.join(__dirname, "models");
const MODEL_NAME = "bias-model";

// Sentences shorter than this are usually headings, captions, or leftover page text.
const MIN_WORDS = 6;
// Longer "sentences" are usually run-together headline lists, menus, or ads, not article prose.
const MAX_WORDS = 60;
// Cap the work per request so one very long page cannot use up the server's CPU.
const MAX_SENTENCES = 200;
// A sentence counts as biased when the model's BIASED probability reaches this value.
const BIASED_THRESHOLD = 0.5;
// Number of flagged sentences returned to the popup.
const TOP_FLAGGED = 3;
// With fewer sentences than this, one sentence swings the score too much to trust it.
const MIN_CONFIDENT_SENTENCES = 5;
// Below this average confidence (0 to 100), the popup warns that the result is uncertain.
const LOW_CONFIDENCE = 65;

let classifierPromise = null;

// Load the model once and reuse it. transformers.js is an ES module, so it is imported dynamically.
function loadClassifier() {
  if (!classifierPromise) {
    classifierPromise = (async () => {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowRemoteModels = false;
      env.localModelPath = MODELS_DIR;
      return pipeline("text-classification", MODEL_NAME, { dtype: "q8" });
    })();
    // Let a later request retry if loading failed (for example, the model folder was missing).
    classifierPromise.catch(() => {
      classifierPromise = null;
    });
  }
  return classifierPromise;
}

// Split article text into sentences and remember where each one starts and ends.
// Each line is split on its own, so separate headlines or links never merge into one sentence.
function splitSentences(text) {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  const sentences = [];
  const linePattern = /[^\n]+/g;
  let line;

  while ((line = linePattern.exec(text)) !== null) {
    for (const { segment, index } of segmenter.segment(line[0])) {
      const trimmed = segment.trim();
      const wordCount = trimmed.split(/\s+/).length;
      if (wordCount < MIN_WORDS || wordCount > MAX_WORDS) {
        continue;
      }
      const startOffset = line.index + index + segment.indexOf(trimmed);
      sentences.push({ text: trimmed, startOffset, endOffset: startOffset + trimmed.length });
    }
  }

  return sentences.slice(0, MAX_SENTENCES);
}

// Map the share of flagged sentences to the label shown in the popup.
function labelForScore(score) {
  if (score < 15) return "Low";
  if (score <= 35) return "Moderate";
  return "High";
}

// How sure the model is overall: the average of how far each sentence is from a coin flip.
// A sentence at 0.95 or 0.05 counts as 95% sure; one at 0.5 counts as 50% sure.
function confidenceFor(probabilities) {
  if (probabilities.length === 0) return null;
  const total = probabilities.reduce((sum, p) => sum + Math.max(p, 1 - p), 0);
  return Math.round((100 * total) / probabilities.length);
}

// Explain why a result should not be trusted, or return null when it looks reliable.
function lowConfidenceReason(sentenceCount, confidence) {
  if (sentenceCount === 0) return "No full sentences were found to analyze.";
  if (sentenceCount < MIN_CONFIDENT_SENTENCES) {
    return `Only ${sentenceCount} full sentence${sentenceCount === 1 ? " was" : "s were"} found, which is too few for a reliable score.`;
  }
  if (confidence < LOW_CONFIDENCE) {
    return "The model was unsure about many sentences on this page, so treat this score as a rough guess.";
  }
  return null;
}

// Turn per-sentence probabilities into the article score and the top flagged sentences.
function scoreSentences(sentences, biasedProbabilities) {
  const scored = sentences.map((sentence, i) => ({ ...sentence, probability: biasedProbabilities[i] }));
  const flagged = scored.filter((sentence) => sentence.probability >= BIASED_THRESHOLD);
  const score = scored.length === 0 ? 0 : Math.round((100 * flagged.length) / scored.length);
  const confidence = confidenceFor(scored.map((sentence) => sentence.probability));
  const reason = lowConfidenceReason(scored.length, confidence);

  return {
    score,
    label: labelForScore(score),
    confidence,
    lowConfidence: reason !== null,
    lowConfidenceReason: reason,
    sentenceCount: scored.length,
    flaggedCount: flagged.length,
    neutralCount: scored.length - flagged.length,
    flaggedPassages: flagged
      .sort((a, b) => b.probability - a.probability)
      .slice(0, TOP_FLAGGED)
      .map(({ text, startOffset, endOffset, probability }) => ({
        text,
        startOffset,
        endOffset,
        biasScore: Math.round(probability * 100),
      })),
  };
}

// Run the model on every sentence and return the BIASED probability for each one.
async function classifySentences(sentences) {
  if (sentences.length === 0) {
    return [];
  }
  const classify = await loadClassifier();
  // top_k: null returns both labels, so the BIASED probability is always available.
  const outputs = await classify(sentences.map((s) => s.text), { top_k: null });
  return outputs.map((labels) => labels.find((l) => l.label === "BIASED")?.score ?? 0);
}

async function analyzeText(text) {
  const sentences = splitSentences(text);
  const probabilities = await classifySentences(sentences);
  return scoreSentences(sentences, probabilities);
}

module.exports = {
  analyzeText, loadClassifier, splitSentences, scoreSentences, labelForScore, confidenceFor, MODELS_DIR,
};
