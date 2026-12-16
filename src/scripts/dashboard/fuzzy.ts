/**
 * Typo-tolerant fuzzy matching & ranking engine for LabRepo Global Search.
 */

function boundedLevenshtein(a: string, b: string, maxDist = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    let rowMin = curr[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      curr.push(val);
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev = curr;
  }
  return prev[n];
}

function subsequenceScore(query: string, target: string): number {
  if (!query || !target) return 0;
  let qi = 0;
  let consecutive = 0;
  let score = 0;
  let firstMatchIdx = -1;

  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      if (firstMatchIdx === -1) firstMatchIdx = ti;
      consecutive++;
      score += 10 + consecutive * 6;
      if (ti === 0 || /[\s._\-/]/.test(target[ti - 1])) {
        score += 14; // Word-boundary bonus
      }
      qi++;
    } else {
      consecutive = 0;
    }
  }

  if (qi < query.length) return 0;
  // Penalize long gaps / late start
  return Math.max(1, score - firstMatchIdx - Math.floor((target.length - query.length) * 0.3));
}

/**
 * Computes a relevance score (>= 0). Returns 0 if there is no fuzzy match.
 */
export function fuzzyScore(rawQuery: string, ...fields: Array<string | undefined | null>): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 1;

  const queryTokens = query.split(/\s+/).filter(Boolean);
  const normalizedFields = fields
    .filter((f): f is string => Boolean(f && f.trim()))
    .map((f) => f.toLowerCase());

  if (normalizedFields.length === 0) return 0;

  let totalScore = 0;

  for (const token of queryTokens) {
    let bestTokenScore = 0;

    for (let fi = 0; fi < normalizedFields.length; fi++) {
      const field = normalizedFields[fi];
      const fieldWeight = fi === 0 ? 1.5 : 1.0; // Primary field (e.g. filename) ranks higher

      if (field === token) {
        bestTokenScore = Math.max(bestTokenScore, 220 * fieldWeight);
        continue;
      }
      if (field.startsWith(token)) {
        bestTokenScore = Math.max(bestTokenScore, 170 * fieldWeight);
        continue;
      }
      const idx = field.indexOf(token);
      if (idx !== -1) {
        const boundaryBoost = idx === 0 || /[\s._\-/]/.test(field[idx - 1]) ? 30 : 0;
        bestTokenScore = Math.max(bestTokenScore, (125 + boundaryBoost - Math.min(idx, 40)) * fieldWeight);
        continue;
      }

      // Subsequence match (handles skipped chars like "bsort" -> "bubble_sort.c")
      const subScore = subsequenceScore(token, field);
      if (subScore > 0) {
        bestTokenScore = Math.max(bestTokenScore, Math.min(110, subScore) * fieldWeight);
      }

      // Word-level edit-distance typo tolerance (handles "asgnmt" / "labb" / "algoritm")
      if (token.length >= 3) {
        const words = field.split(/[\s._\-/]+/).filter(Boolean);
        const maxDist = token.length >= 6 ? 2 : 1;
        for (const word of words) {
          if (Math.abs(word.length - token.length) <= maxDist) {
            const dist = boundedLevenshtein(token, word, maxDist);
            if (dist <= maxDist) {
              bestTokenScore = Math.max(bestTokenScore, (95 - dist * 25) * fieldWeight);
            }
          }
          // Prefix typo tolerance
          if (word.length > token.length) {
            const slice = word.slice(0, token.length);
            const dist = boundedLevenshtein(token, slice, 1);
            if (dist <= 1) {
              bestTokenScore = Math.max(bestTokenScore, (85 - dist * 20) * fieldWeight);
            }
          }
        }
      }
    }

    if (bestTokenScore === 0) return 0; // All query tokens must match at least one field
    totalScore += bestTokenScore;
  }

  return Math.round(totalScore);
}
