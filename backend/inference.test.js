const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { splitSentences, scoreSentences, labelForScore, confidenceFor, analyzeText, MODELS_DIR } = require("./inference");

test("splitSentences keeps full sentences with their positions", () => {
  const text = "Breaking news. The senator unveiled the new bill on Tuesday morning. "
    + "Critics called it a reckless scheme that will hurt families.";
  const sentences = splitSentences(text);

  assert.equal(sentences.length, 2);
  assert.equal(sentences[0].text, "The senator unveiled the new bill on Tuesday morning.");
  for (const sentence of sentences) {
    assert.equal(text.slice(sentence.startOffset, sentence.endOffset), sentence.text);
  }
});

test("splitSentences drops short fragments", () => {
  assert.deepEqual(splitSentences("Home. Sports. Weather. Sign in."), []);
});

test("splitSentences keeps separate lines apart and skips run-on blocks", () => {
  const headlines = Array.from({ length: 15 }, (_, i) => `Headline number ${i} about the news today`).join(" ");
  const text = "Officials said the storm knocked out power to many homes\n"
    + "Read more stories like this from our team\n"
    + headlines;
  const sentences = splitSentences(text);

  assert.deepEqual(sentences.map((s) => s.text), [
    "Officials said the storm knocked out power to many homes",
    "Read more stories like this from our team",
  ]);
  for (const sentence of sentences) {
    assert.equal(text.slice(sentence.startOffset, sentence.endOffset), sentence.text);
  }
});

test("labelForScore uses the plan's thresholds", () => {
  assert.equal(labelForScore(0), "Low");
  assert.equal(labelForScore(14), "Low");
  assert.equal(labelForScore(15), "Moderate");
  assert.equal(labelForScore(35), "Moderate");
  assert.equal(labelForScore(36), "High");
});

test("scoreSentences reports the share of flagged sentences and the top three", () => {
  const sentences = ["a", "b", "c", "d", "e"].map((text, i) => ({ text, startOffset: i, endOffset: i + 1 }));
  const result = scoreSentences(sentences, [0.9, 0.1, 0.6, 0.95, 0.7]);

  assert.equal(result.score, 80);
  assert.equal(result.label, "High");
  assert.equal(result.flaggedCount, 4);
  assert.deepEqual(result.flaggedPassages.map((p) => p.text), ["d", "a", "e"]);
  assert.equal(result.flaggedPassages[0].biasScore, 95);
  assert.equal(result.neutralCount, 1);
});

test("confidenceFor averages how far each sentence is from 50/50", () => {
  assert.equal(confidenceFor([]), null);
  assert.equal(confidenceFor([0.9, 0.1]), 90);
  assert.equal(confidenceFor([0.5, 1]), 75);
});

test("scoreSentences reports confidence and trusts a clear, long enough article", () => {
  const sentences = ["a", "b", "c", "d", "e"].map((text, i) => ({ text, startOffset: i, endOffset: i + 1 }));
  const result = scoreSentences(sentences, [0.95, 0.05, 0.9, 0.1, 0.02]);
  assert.equal(result.confidence, 94);
  assert.equal(result.lowConfidence, false);
  assert.equal(result.lowConfidenceReason, null);
});

test("scoreSentences warns when there are too few sentences", () => {
  const sentences = ["a", "b"].map((text, i) => ({ text, startOffset: i, endOffset: i + 1 }));
  const result = scoreSentences(sentences, [0.99, 0.01]);
  assert.equal(result.lowConfidence, true);
  assert.match(result.lowConfidenceReason, /too few/);
});

test("scoreSentences warns when the model is unsure", () => {
  const sentences = ["a", "b", "c", "d", "e"].map((text, i) => ({ text, startOffset: i, endOffset: i + 1 }));
  const result = scoreSentences(sentences, [0.55, 0.45, 0.6, 0.5, 0.52]);
  assert.ok(result.confidence < 65);
  assert.equal(result.lowConfidence, true);
  assert.match(result.lowConfidenceReason, /unsure/);
});

test("scoreSentences handles an article with no sentences", () => {
  const result = scoreSentences([], []);
  assert.equal(result.score, 0);
  assert.equal(result.label, "Low");
  assert.deepEqual(result.flaggedPassages, []);
  assert.equal(result.confidence, null);
  assert.equal(result.lowConfidence, true);
});

// Runs only when the trained model has been unzipped into backend/models/bias-model.
const hasModel = fs.existsSync(path.join(MODELS_DIR, "bias-model", "onnx", "model_quantized.onnx"));

test("analyzeText runs the real model", { skip: !hasModel && "model not installed" }, async () => {
  const result = await analyzeText(
    "The city council approved the new budget on Tuesday after a long meeting. "
    + "Critics called the plan a reckless giveaway that will bankrupt hardworking families."
  );
  assert.equal(result.sentenceCount, 2);
  assert.ok(result.score >= 0 && result.score <= 100);
  assert.ok(result.confidence >= 50 && result.confidence <= 100);
  assert.equal(result.lowConfidence, true); // only 2 sentences
});
