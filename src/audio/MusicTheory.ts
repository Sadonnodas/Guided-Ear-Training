import type { MusicalKey, ScaleDegree, ScaleType, NoteInfo, MelodyDifficulty } from "../types";

// --- Root notes in MIDI ---
const ROOT_MIDI: Record<MusicalKey, number> = {
  "C": 60, "Cs": 61, "D": 62, "Ds": 63,
  "E": 64, "F": 65, "Fs": 66, "G": 67,
  "Gs": 68, "A": 69, "As": 70, "B": 71
};

// --- Global vocal range constraints (used as default) ---
const DEFAULT_MIN_MIDI = 43; // G2 - lowest sample
const DEFAULT_MAX_MIDI = 67; // G4 - highest sample

// --- Degree to Semitone Mapping ---
const DEGREE_TO_SEMITONE: Record<ScaleDegree, number> = {
  "1": 0, "b2": 1, "2": 2, "b3": 3,
  "3": 4, "4": 5, "#4": 6, "5": 7,
  "b6": 8, "6": 9, "b7": 10, "7": 11
};

// --- Define Which Notes Exist in Each Scale ---
const SCALE_DEGREES: Record<ScaleType, ScaleDegree[]> = {
  "Major": ["1", "2", "3", "4", "5", "6", "7"],
  "Minor": ["1", "2", "b3", "4", "5", "b6", "b7"],
  "PentatonicMajor": ["1", "2", "3", "5", "6"],
  "PentatonicMinor": ["1", "b3", "4", "5", "b7"],
  "Chromatic": ["1", "b2", "2", "b3", "3", "4", "#4", "5", "b6", "6", "b7", "7"]
};

/**
 * The widest interval, in semitones, that a difficulty will place between two
 * consecutive notes.
 *
 * Exported because the melody generator needs the same number: it has to know
 * when a note it just placed exceeded the cap (which happens when no octave of
 * the wanted degree fits both the cap and the vocal range) so it can try a
 * different degree instead of letting the excesses pile up. Two copies of
 * these numbers would drift apart.
 *
 * easiest: max a perfect 4th per jump. The old rule was "max 4, one
 * perfect-5th exception", but the exception flag only fires on intervals > 7
 * semitones — which the 7-semitone cap itself made impossible — so easiest was
 * effectively just "max 7" and felt the same as easy. A plain cap at 5 keeps
 * most motion stepwise (1↔2, 2↔3) while still letting one-step jumps like 1→4
 * or 5→1 happen, so degrees 4-7 stay reachable inside a short melody.
 */
export function jumpLimitFor(difficulty: MelodyDifficulty, hasLeaped: boolean): number {
  if (difficulty === "easiest") return 5;
  if (difficulty === "easy") return 7; // Perfect 5th - NO EXCEPTIONS
  if (difficulty === "normal" && hasLeaped) return 7;
  return 12; // normal before its leap, and hard
}

/**
 * Get a valid MIDI note for a given degree, respecting:
 * - Difficulty-based jump limits (STRICTLY ENFORCED)
 * - Vocal or fretboard range constraints
 * - Octave selection for smooth voice leading
 *
 * CRITICAL FIX: Now returns the ACTUAL degree that corresponds to the final MIDI note
 * This prevents the bug where vocal samples sing the wrong degree due to clamping
 */
export function getNoteForDegree(
  key: MusicalKey,
  degree: ScaleDegree,
  scaleType: ScaleType, 
  previousMidi: number | null = null,
  difficulty: MelodyDifficulty = "normal",
  hasLeaped: boolean = false,
  minLimit?: number,
  maxLimit?: number
): NoteInfo {
  const rootMidi = ROOT_MIDI[key];
  const interval = DEGREE_TO_SEMITONE[degree]; 
  
  const minMidi = minLimit ?? DEFAULT_MIN_MIDI;
  const maxMidi = maxLimit ?? DEFAULT_MAX_MIDI;

  let targetMidi = rootMidi + interval;

  if (previousMidi !== null) {
    // Generate candidates from -48 to +48 semitones (4 octaves in each direction)
    const candidates: number[] = [];
    for (let octaveOffset = -48; octaveOffset <= 48; octaveOffset += 12) {
      candidates.push(targetMidi + octaveOffset);
    }
    
    // STRICT DIFFICULTY ENFORCEMENT
    const jumpLimit = jumpLimitFor(difficulty, hasLeaped);

    // STEP 1: Find all candidates that respect BOTH range AND jump limit
    const valid = candidates.filter(m => {
        const withinRange = m >= minMidi && m <= maxMidi;
        const jumpDist = Math.abs(m - previousMidi);
        return withinRange && jumpDist <= jumpLimit;
    });

    // STEP 2: Choose among valid candidates, biased by difficulty.
    // The candidates are sorted closest-first; easier difficulties favour the
    // closest note (small steps), harder difficulties favour the larger leaps.
    // Without this bias, every difficulty just picked the closest note and the
    // higher jump limits were never actually exercised.
    if (valid.length > 0) {
      valid.sort((a, b) => Math.abs(a - previousMidi) - Math.abs(b - previousMidi));

      // Exponent < 1 skews the pick toward larger jumps, > 1 toward smaller.
      const biasExp =
        difficulty === "easiest" ? 4.0 :
        difficulty === "easy"    ? 2.2 :
        difficulty === "hard"    ? 0.45 :
        1.0; // normal — roughly uniform across the valid range

      const skewed = Math.pow(Math.random(), biasExp);
      const idx = Math.min(valid.length - 1, Math.floor(skewed * valid.length));
      targetMidi = valid[idx];
    } else {
      // STEP 3: NO VALID CANDIDATES
      // No octave of this degree is both in range and within the difficulty's
      // jump limit, so one of the two rules has to give.
      //
      // It used to repeat the previous note. That is the worst of the options
      // available, because the degree returned below is derived from the
      // pitch that ends up being played — so repeating silently replaces the
      // degree the melody asked for with the previous one, and a few of those
      // in a row turn a melody into one note sung six times. Reported exactly
      // that way.
      //
      // Keeping the degree and accepting a wider interval than the difficulty
      // would like is the smaller compromise: the melody still contains what
      // it was built to contain.
      const inRange = candidates.filter(m => m >= minMidi && m <= maxMidi);
      targetMidi = inRange.length
        ? inRange.reduce((best, m) =>
            Math.abs(m - previousMidi) < Math.abs(best - previousMidi) ? m : best)
        : previousMidi;
    }
  } else {
    // Starting note logic - also check wider range
    const startCandidates: number[] = [];
    for (let octaveOffset = -48; octaveOffset <= 48; octaveOffset += 12) {
      startCandidates.push(targetMidi + octaveOffset);
    }
    const validStart = startCandidates.filter(m => m >= minMidi && m <= maxMidi);
    
    if (validStart.length > 0) {
        // Pick a random octave inside the allowed range. Anchoring the start
        // to the middle made melodies cluster there — over many cycles the
        // extremes (e.g. high/low notes of a fretboard shape) would almost
        // never appear. Randomising the start spreads coverage across the
        // full range over time; voice-leading on subsequent notes still keeps
        // each individual melody coherent.
        targetMidi = validStart[Math.floor(Math.random() * validStart.length)];
    } else {
        // CRITICAL FIX: Clamp if no valid starting notes
        targetMidi = Math.max(minMidi, Math.min(maxMidi, targetMidi));
    }
  }

  // CRITICAL: Final safety clamp to ensure we NEVER go outside range
  targetMidi = Math.max(minMidi, Math.min(maxMidi, targetMidi));

  // *** CRITICAL FIX: Calculate the ACTUAL degree for this MIDI note ***
  // This prevents the bug where we play MIDI 60 but call it degree "3"
  const actualDegree = getDegreeFromMidi(targetMidi, key, scaleType);
  
  // Build the final frequency
  const freq = 440 * Math.pow(2, (targetMidi - 69) / 12);

  return {
    degree: actualDegree,  // Use ACTUAL degree, not requested degree
    midi: targetMidi,
    frequency: freq,
    label: `${actualDegree} (${targetMidi})`
  };
}

/**
 * Convert a MIDI note back to its scale degree in a given key
 * Used when MIDI gets clamped - need to figure out what degree it actually is now
 */
export function getDegreeFromMidi(
  midi: number, 
  key: MusicalKey, 
  scaleType: ScaleType
): ScaleDegree {
  const rootMidi = ROOT_MIDI[key];
  const semitones = ((midi - rootMidi) % 12 + 12) % 12; // Modulo 12 for interval within octave
  
  // Find which degree corresponds to this interval
  const degrees = SCALE_DEGREES[scaleType];
  
  for (const degree of degrees) {
    if (DEGREE_TO_SEMITONE[degree] === semitones) {
      return degree;
    }
  }
  
  // If not an exact match (chromatic or edge case), find closest
  let closestDegree: ScaleDegree = degrees[0];
  let minDiff = 12;
  
  for (const degree of degrees) {
    const diff = Math.abs(DEGREE_TO_SEMITONE[degree] - semitones);
    if (diff < minDiff) {
      minDiff = diff;
      closestDegree = degree;
    }
  }
  
  return closestDegree;
}

/**
 * Convert a step offset from root note to the corresponding scale degree
 */
export function getDegreeLabelFromStep(step: number, scaleType: ScaleType): ScaleDegree {
  const degrees = SCALE_DEGREES[scaleType];
  const index = ((step % degrees.length) + degrees.length) % degrees.length;
  return degrees[index];
}

/**
 * Get steps from root for a given MIDI note
 */
export function getScaleStepsFromRoot(midi: number, rootNote: MusicalKey, scaleType: ScaleType): number {
  const rootMidi = ROOT_MIDI[rootNote];
  const semitones = midi - rootMidi;
  const degrees = SCALE_DEGREES[scaleType];
  
  const allSemitones = degrees.map(d => DEGREE_TO_SEMITONE[d]);
  
  let bestMatch = 0;
  let minDiff = Infinity;
  
  for (let octaveShift = -3; octaveShift <= 3; octaveShift++) {
    for (let i = 0; i < allSemitones.length; i++) {
      const candidateSemitones = allSemitones[i] + (octaveShift * 12);
      const diff = Math.abs(candidateSemitones - semitones);
      if (diff < minDiff) {
        minDiff = diff;
        bestMatch = i + (octaveShift * degrees.length);
      }
    }
  }
  
  return bestMatch;
}

/**
 * Get all available degrees for a given scale
 */
export function getAvailableDegrees(scaleType: ScaleType): ScaleDegree[] {
  return SCALE_DEGREES[scaleType];
}