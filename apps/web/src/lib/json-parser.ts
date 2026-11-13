export function safeParseJSON(raw: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== "string") return null;

  let text = raw.trim();

  const fencedMatch = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (fencedMatch) {
    text = fencedMatch[1].trim();
  }

  try {
    return JSON.parse(text);
  } catch {}

  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[0]);
    } catch {}
  }

  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (text[i] === "}") {
      depth--;
      if (depth === 0 && start !== -1) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {}
      }
    }
  }

  if (start !== -1 && depth > 0) {
    let partial = text.slice(start);
    let inStr = false;
    let escape = false;
    for (let i = 0; i < partial.length; i++) {
      if (escape) { escape = false; continue; }
      if (partial[i] === "\\") { escape = true; continue; }
      if (partial[i] === '"') { inStr = !inStr; continue; }
    }
    if (inStr) partial += '"';
    partial = partial.replace(/,\s*$/, "");
    while (depth > 0) { partial += "}"; depth--; }
    try {
      return JSON.parse(partial);
    } catch {}
  }

  return null;
}

export function extractPartialJSON(raw: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  const fieldPatterns = [
    { key: "overallScore", pattern: /"overallScore"\s*:\s*(\d+)/ },
    { key: "summary", pattern: /"summary"\s*:\s*"([^"]+)"/ },
    { key: "nextBestAction", pattern: /"nextBestAction"\s*:\s*"([^"]+)"/ },
    { key: "fitScore", pattern: /"fitScore"\s*:\s*(\d+)/ },
    { key: "gapAnalysis", pattern: /"gapAnalysis"\s*:\s*"([^"]+)"/ },
    { key: "question", pattern: /"question"\s*:\s*"([^"]+)"/g },
    { key: "answer", pattern: /"answer"\s*:\s*"([^"]+)"/g },
    { key: "score", pattern: /"score"\s*:\s*(\d+)/g },
    { key: "interviewerIntent", pattern: /"interviewerIntent"\s*:\s*"([^"]+)"/g },
    { key: "problemDiagnosis", pattern: /"problemDiagnosis"\s*:\s*"([^"]+)"/g },
    { key: "betterAnswerDirection", pattern: /"betterAnswerDirection"\s*:\s*"([^"]+)"/g },
    { key: "drillSuggestion", pattern: /"drillSuggestion"\s*:\s*"([^"]+)"/g },
  ];

  for (const { key, pattern } of fieldPatterns) {
    const match = pattern.exec(raw);
    if (match) {
      if (pattern.global) {
        const values: string[] = [];
        let m: RegExpExecArray | null;
        pattern.lastIndex = 0;
        while ((m = pattern.exec(raw)) !== null) {
          values.push(m[1]);
        }
        if (values.length > 0) {
          result[key] = values;
        }
      } else {
        const numVal = Number(match[1]);
        result[key] = isNaN(numVal) ? match[1] : numVal;
      }
    }
  }

  const dimPattern = /"dimensions"\s*:\s*\{[^}]+\}/;
  const dimMatch = dimPattern.exec(raw);
  if (dimMatch) {
    const dimsRaw = dimMatch[0];
    const dims: Record<string, number> = {};
    for (const k of ["logic", "expression", "professionalism", "structure", "depth"]) {
      const m = new RegExp(`"${k}"\\s*:\\s*(\\d+)`).exec(dimsRaw);
      if (m) dims[k] = Number(m[1]);
    }
    if (Object.keys(dims).length > 0) result.dimensions = dims;
  }

  const strengthsMatch = raw.match(/"strengths"\s*:\s*\[([^\]]*)\]/);
  if (strengthsMatch) {
    const items = strengthsMatch[1].match(/"([^"]+)"/g);
    if (items) result.strengths = items.map((s) => s.replace(/"/g, ""));
  }

  const weaknessesMatch = raw.match(/"weaknesses"\s*:\s*\[([^\]]*)\]/);
  if (weaknessesMatch) {
    const items = weaknessesMatch[1].match(/"([^"]+)"/g);
    if (items) result.weaknesses = items.map((s) => s.replace(/"/g, ""));
  }

  const suggestionsMatch = raw.match(/"suggestions"\s*:\s*\[([^\]]*)\]/);
  if (suggestionsMatch) {
    const items = suggestionsMatch[1].match(/"([^"]+)"/g);
    if (items) result.suggestions = items.map((s) => s.replace(/"/g, ""));
  }

  const bestFitMatch = raw.match(/"bestFitRoles"\s*:\s*\[([^\]]*)\]/);
  if (bestFitMatch) {
    const items = bestFitMatch[1].match(/"([^"]+)"/g);
    if (items) result.bestFitRoles = items.map((s) => s.replace(/"/g, ""));
  }

  const topicsMatch = raw.match(/"mockInterviewTopics"\s*:\s*\[([^\]]*)\]/);
  if (topicsMatch) {
    const items = topicsMatch[1].match(/"([^"]+)"/g);
    if (items) result.mockInterviewTopics = items.map((s) => s.replace(/"/g, ""));
  }

  return result;
}