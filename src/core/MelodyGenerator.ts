import { getNoteForDegree, jumpLimitFor } from "../audio/MusicTheory";
import type { NoteEvent, MusicalKey, ScaleType, ScaleDegree, MelodyConstraints, MelodyDifficulty, RhythmStyle } from "../types";

interface GeneratorOptions {
  key: MusicalKey;
  scaleType: ScaleType;
  constraints: MelodyConstraints;
}

// --- Root notes in MIDI (duplicated from MusicTheory.ts for range checking) ---
const ROOT_MIDI: Record<MusicalKey, number> = {
  "C": 60, "Cs": 61, "D": 62, "Ds": 63,
  "E": 64, "F": 65, "Fs": 66, "G": 67,
  "Gs": 68, "A": 69, "As": 70, "B": 71
};

const DEGREE_TO_SEMITONE: Record<ScaleDegree, number> = {
  "1": 0, "b2": 1, "2": 2, "b3": 3,
  "3": 4, "4": 5, "#4": 6, "5": 7,
  "b6": 8, "6": 9, "b7": 10, "7": 11
};

/**
 * Check if a degree can be played within the vocal range
 * A degree is playable if at least one octave of it fits within minMidi to maxMidi
 * 
 * FIXED: Now checks a wider range of octaves to handle all key/range combinations
 */
export function isDegreePlayableInRange(
  degree: ScaleDegree,
  key: MusicalKey,
  minMidi: number,
  maxMidi: number
): boolean {
  const rootMidi = ROOT_MIDI[key];
  const interval = DEGREE_TO_SEMITONE[degree];
  
  // Calculate base pitch (degree relative to root)
  const basePitch = rootMidi + interval;
  
  // Check octaves from very low to very high (covers full MIDI range)
  // This ensures we find the note even if root is in a high octave
  for (let octaveOffset = -48; octaveOffset <= 48; octaveOffset += 12) {
    const candidate = basePitch + octaveOffset;
    if (candidate >= minMidi && candidate <= maxMidi) {
      return true; // Found at least one playable octave
    }
  }
  
  return false; // No octaves of this degree fit in range
}

// Minimum number of melodic leaps (a minor 3rd or larger) a melody should
// contain at each difficulty. Higher difficulties demand more leaps so "hard"
// reliably produces harder melodies, not just a higher interval ceiling.
const MIN_LEAPS: Record<MelodyDifficulty, number> = {
  easiest: 0,
  easy: 1,
  normal: 1,
  hard: 2,
};

const LEAP_SEMITONES = 3; // A minor 3rd or larger counts as a leap.

function countLeaps(melody: NoteEvent[]): number {
  let leaps = 0;
  for (let i = 1; i < melody.length; i++) {
    if (Math.abs(melody[i].noteInfo.midi - melody[i - 1].noteInfo.midi) >= LEAP_SEMITONES) {
      leaps++;
    }
  }
  return leaps;
}

/**
 * Generate a melody, retrying until it has enough leaps for the chosen
 * difficulty. Generation is cheap (4 notes), so a few attempts cost nothing;
 * if the range is too narrow to ever hit the target we keep the leapiest
 * attempt instead of looping forever.
 */
/**
 * Bar patterns, four beats each, built from half, quarter and eighth notes.
 *
 * Patterns rather than a free partition of the bar. Picking lengths freely
 * made rhythms that totalled correctly and were awkward to sing — three
 * beats then three then one is arithmetic, not a rhythm. These are shapes
 * that land on the beat.
 *
 * No rests. They were tried and taken out: these are sung samples, whole
 * syllables, so a rest is not silence but a voice cut off part-way through a
 * word. That reads as the app glitching rather than as a rest, and the
 * fade needed to make one only draws attention to it.
 */
const BAR_PATTERNS: Record<RhythmStyle, number[][]> = {
  steady: [[2, 2]],
  varied: [
    [2, 2], [2, 1, 1], [1, 1, 2], [1, 1, 1, 1], [1, 2, 1],
  ],
  complex: [
    [2, 2], [2, 1, 1], [1, 1, 2], [1, 1, 1, 1], [1, 2, 1],
    [1, 0.5, 0.5, 2], [2, 0.5, 0.5, 1], [0.5, 0.5, 1, 2], [2, 1, 0.5, 0.5],
    [1, 1, 0.5, 0.5, 1], [0.5, 0.5, 1, 1, 1], [1, 0.5, 0.5, 1, 1],
    [0.5, 0.5, 0.5, 0.5, 2], [1, 1, 1, 0.5, 0.5],
  ],
};

/**
 * The most times one degree may be sung in a row. Two in a row is musical;
 * six is not a melody at all.
 */
const MAX_SAME_IN_A_ROW = 3;

/**
 * How many intervals wider than the difficulty's jump limit one melody may
 * contain.
 *
 * There has to be some allowance. When no octave of the wanted degree fits
 * both the jump limit and the vocal range, something has to give, and
 * `getNoteForDegree` rightly keeps the degree and takes the wider interval —
 * silently substituting a different degree is what produced "1 5 5 5 5 5 5".
 * But the compromise only stays small if it stays rare: an "easiest" melody
 * with four tenths in it is not easiest by any reading. So one note per melody
 * may exceed the cap, and after that the generator looks for another degree
 * from the pool that fits inside it.
 *
 * Unavoidable cases remain. A vocal range of exactly one octave holds just one
 * octave of each degree, so the interval between any two degrees is fixed and
 * no choice of degree can shrink it; there the allowance is simply exceeded.
 */
const MAX_OVERSIZED_JUMPS = 1;

/** A melody is two bars, as it has always been. */
const BARS_PER_MELODY = 2;

/**
 * How long a note has to last, in seconds, for a degree with an accidental to
 * be worth singing on it.
 *
 * The sung samples name the accidental first — "flat", a gap, then the
 * number, both syllables on the same pitch. Measured across all 125 of them,
 * the number does not begin until 0.364-0.658 s in (median 0.526; b3 is the
 * slowest, b7 the quickest). A note shorter than that is heard as "fla-" and
 * never says which degree it was. Only the name is lost, never the pitch:
 * both syllables sing the same note to within 0.14 semitones.
 *
 * 0.78 s is taken from the worst sample: 0.78 of hold plus the fade that runs
 * past the note's end leaves roughly 0.22 s of the number, which is a safe
 * margin for every degree rather than a close shave for the slowest.
 *
 * Against the tempos the app offers, that means an accidental takes a half
 * note (2.00, 1.50, 1.20, 1.00 and 0.80 s at 60, 80, 100, 120 and 150 BPM —
 * all of them clear it) and may take a quarter note only at 60 BPM, where a
 * quarter is a full second.
 *
 * This was once 0.49 s, which worked because the samples had been edited to
 * reach the number sooner. That edit was reverted for sounding rushed, so the
 * whole of the problem is handled here now. If the samples are ever changed,
 * re-measure: this number is a fact about those files, not a preference.
 */
const ACCIDENTAL_MIN_SECONDS = 0.78;

/** Degrees whose sung sample says "flat" or "sharp" before the number. */
const hasAccidental = (degree: ScaleDegree): boolean =>
  degree.includes('b') || degree.includes('#');

/**
 * `minLongSlot` is a note length, in beats, that at least one bar should
 * contain — used when the melody's degrees include an accidental, which needs
 * a note long enough to say its name. Without this the degrees were asked to
 * fit a rhythm already chosen, and a bar of four quarter notes simply had
 * nowhere to put one: the melody then either dropped the accidental or clipped
 * it, both of which this is meant to avoid.
 *
 * Each bar still picks freely among the patterns that qualify, so this costs
 * variety only where it has to: of the fourteen complex patterns, nine contain
 * a half note, as do four of the five varied ones.
 */
function buildRhythm(style: RhythmStyle, minLongSlot?: number): number[] {
  const all = BAR_PATTERNS[style] ?? BAR_PATTERNS.steady;
  const roomy = minLongSlot === undefined
    ? all
    : all.filter(pattern => pattern.some(beats => beats >= minLongSlot));
  const patterns = roomy.length ? roomy : all;

  const beats: number[] = [];
  for (let bar = 0; bar < BARS_PER_MELODY; bar++) {
    const pattern = patterns[Math.floor(Math.random() * patterns.length)];
    beats.push(...pattern);
  }
  return beats;
}

/**
 * The degrees this melody is allowed to use — at most `size` of them.
 *
 * Rhythm adds note events, not new pitches to recognise: a bar of six notes
 * drawn from four degrees is a rhythm exercise, a bar of six different
 * degrees is a different and much harder exercise. Anything asked for by
 * name — the start, the end, the focused degrees — takes its place first.
 */
function buildDegreePool(
  size: number,
  playable: ScaleDegree[],
  required: (ScaleDegree | undefined)[],
): ScaleDegree[] {
  const pool: ScaleDegree[] = [];
  for (const degree of required) {
    if (degree && playable.includes(degree) && !pool.includes(degree) && pool.length < size) {
      pool.push(degree);
    }
  }
  const spare = playable.filter((d) => !pool.includes(d)).sort(() => Math.random() - 0.5);
  while (pool.length < size && spare.length) pool.push(spare.pop()!);
  return pool.length ? pool : ["1"];
}

export function generateMelody(options: GeneratorOptions): NoteEvent[] {
  const difficulty = options.constraints.difficulty || "normal";
  const minLeaps = MIN_LEAPS[difficulty] ?? 0;

  let best: NoteEvent[] = [];
  let bestLeaps = -1;

  for (let attempt = 0; attempt < 25; attempt++) {
    const melody = buildMelody(options);
    const leaps = countLeaps(melody);
    if (leaps >= minLeaps) return melody;
    if (leaps > bestLeaps) {
      bestLeaps = leaps;
      best = melody;
    }
  }
  return best;
}

function buildMelody(options: GeneratorOptions): NoteEvent[] {
  const { key, scaleType, constraints } = options;
  const { allowedDegrees, focusedDegrees, startDegree, endDegree, length } = constraints;
  
  // CRITICAL FIX: Filter allowed degrees to only those playable in the current vocal range
  const minMidi = constraints.minMidi ?? 43; // Default vocal range
  const maxMidi = constraints.maxMidi ?? 67;
  
  const playableDegrees = allowedDegrees.filter(degree => 
    isDegreePlayableInRange(degree, key, minMidi, maxMidi)
  );
  
  // Safety: If no degrees are playable (shouldn't happen), fall back to "1"
  if (playableDegrees.length === 0) {
    console.warn(`No degrees playable in range ${minMidi}-${maxMidi} for key ${key}. Falling back to degree "1".`);
    playableDegrees.push("1");
  }
  
  // 1. The degrees this melody may use. `length` is the number of DIFFERENT
  // degrees, not the number of notes — a busier rhythm repeats them rather
  // than introducing more to recognise.
  const pool = buildDegreePool(
    Math.max(1, Math.min(length, playableDegrees.length)),
    playableDegrees,
    [startDegree, endDegree, ...(focusedDegrees ?? [])],
  );

  // 2. Then the rhythm, which decides how many notes there are to fill. This
  // order matters: if any of the degrees carries an accidental, the rhythm is
  // chosen so there is a note long enough to sing its name on.
  const beatSeconds = constraints.beatSeconds;
  const needsRoom = beatSeconds !== undefined && pool.some(hasAccidental);
  const slots = buildRhythm(
    constraints.rhythm || "steady",
    needsRoom ? ACCIDENTAL_MIN_SECONDS / beatSeconds : undefined,
  );
  const sounding = slots.length;

  // Whether an accidental sung on slot `i` would get far enough in to be
  // heard. With no tempo given, nothing is treated as too short.
  const fitsAccidental = (i: number): boolean =>
      beatSeconds === undefined || slots[i] * beatSeconds >= ACCIDENTAL_MIN_SECONDS;

  // 3. Place the degrees that were asked for by name.
  const degrees: (ScaleDegree | null)[] = new Array(sounding).fill(null);
  if (startDegree && pool.includes(startDegree)) degrees[0] = startDegree;
  if (endDegree && pool.includes(endDegree)) degrees[sounding - 1] = endDegree;

  if (focusedDegrees && focusedDegrees.length > 0) {
      const focusPool = [...focusedDegrees].filter(d => pool.includes(d)).sort(() => Math.random() - 0.5);
      const emptyIndices = degrees
          .map((val, idx) => val === null ? idx : -1)
          .filter(idx => idx !== -1)
          .sort(() => Math.random() - 0.5);

      while (focusPool.length > 0 && emptyIndices.length > 0) {
          const degree = focusPool.pop()!;
          // A focused degree is the one being drilled, so it is the worst one
          // to lose the name of: if it carries an accidental, give it a slot
          // long enough to be heard before falling back to any slot.
          let pick = emptyIndices.length - 1;
          if (hasAccidental(degree)) {
              const roomy = emptyIndices.findIndex(fitsAccidental);
              if (roomy !== -1) pick = roomy;
          }
          degrees[emptyIndices.splice(pick, 1)[0]] = degree;
      }
  }

  // 4. Fill the rest from the pool, avoiding long runs of one degree and
  //    keeping accidentals off notes too short to say their name.
  for (let i = 0; i < sounding; i++) {
      if (degrees[i] !== null) continue;
      let candidates = [...pool];
      if (i >= MAX_SAME_IN_A_ROW) {
          const run = degrees.slice(i - MAX_SAME_IN_A_ROW, i);
          if (run.every(d => d && d === run[0])) {
              const thinned = candidates.filter(d => d !== run[0]);
              if (thinned.length) candidates = thinned;
          }
      }
      if (!fitsAccidental(i)) {
          // Only a preference: a minor or chromatic scale at a brisk tempo can
          // leave nothing but accidentals to choose from, and dropping them
          // would quietly remove the degrees that most need practising. A
          // clipped name beats a missing degree.
          const natural = candidates.filter(d => !hasAccidental(d));
          if (natural.length) candidates = natural;
      }
      degrees[i] = candidates[Math.floor(Math.random() * candidates.length)];
  }

  // 5. Convert abstract degrees to playable NoteEvents.
  const melody: NoteEvent[] = [];
  let currentBeat = 0;
  let lastMidi: number | null = null;
  let hasLeaped = false; // Internal flag to track if we've already done a big leap

  const difficulty = constraints.difficulty || "normal";
  let oversizedJumps = 0;

  // How many notes at the end of the melody so far already sing this degree.
  const tailRun = (degree: ScaleDegree): number => {
      let n = 0;
      for (let k = melody.length - 1; k >= 0 && melody[k].noteInfo.degree === degree; k--) n++;
      return n;
  };

  slots.forEach((beats, i) => {
      const safeDegree = degrees[i] || "1";
      const cap = jumpLimitFor(difficulty, hasLeaped);
      const isOversized = (midi: number) =>
          lastMidi !== null && Math.abs(midi - lastMidi) > cap;

      const place = (degree: ScaleDegree) =>
          createEvent(degree, key, scaleType, currentBeat, beats, lastMidi, difficulty, hasLeaped, constraints);

      // Both checks are made on the note that will actually be heard, not on
      // the plan above. The degree that comes back is not always the one asked
      // for — it is derived from the pitch that could be placed — which is how
      // "1 5 5 5 5 5 5" got through the run limit in step 4.
      const runOk = (ev: NoteEvent) => tailRun(ev.noteInfo.degree) < MAX_SAME_IN_A_ROW;
      const jumpOk = (ev: NoteEvent) =>
          !isOversized(ev.noteInfo.midi) || oversizedJumps < MAX_OVERSIZED_JUMPS;

      let event = place(safeDegree);

      if (!runOk(event) || !jumpOk(event)) {
          const alternatives = pool
              .filter(d => d !== event.noteInfo.degree)
              .sort(() => Math.random() - 0.5)
              .map(place);

          // A degree that satisfies every rule if there is one; then one that
          // keeps the run and jump limits while clipping an accidental's name;
          // then one that at least keeps the run limit, since a melody stuck
          // on one note is the worse outcome; failing all of it, what we had.
          const nameOk = (ev: NoteEvent) => fitsAccidental(i) || !hasAccidental(ev.noteInfo.degree);
          event = alternatives.find(ev => runOk(ev) && jumpOk(ev) && nameOk(ev))
              ?? alternatives.find(ev => runOk(ev) && jumpOk(ev))
              ?? alternatives.find(runOk)
              ?? event;
      }

      if (isOversized(event.noteInfo.midi)) oversizedJumps++;

      // If this specific note created a leap > 7 semitones, trip the flag
      if (lastMidi !== null && Math.abs(event.noteInfo.midi - lastMidi) > 7) {
          hasLeaped = true;
      }

      melody.push(event);
      currentBeat += beats;
      lastMidi = event.noteInfo.midi;
  });

  return melody;
}

/**
 * Degrees sung below the tonic rather than above it.
 *
 * 7 is the leading tone: against a tonic you are holding, it is heard as the
 * semitone underneath it, not as a major seventh above. Asked to sing "1, 7"
 * people go down, and reported exactly that.
 *
 * b7 is deliberately not in here. It is a whole tone below the tonic rather
 * than a semitone, with much less of that pull, and it reads as part of the
 * scale above the tonic at least as often. If it turns out to want singing
 * below too, this is the only line to change.
 */
const DEGREES_BELOW_TONIC: ReadonlySet<ScaleDegree> = new Set<ScaleDegree>(["7"]);

/** The span the fixed register needs: the 7 below the tonic up to the 7 above. */
const REGISTER_LOW_OFFSET = -1;
const REGISTER_HIGH_OFFSET = 11;

/**
 * Lay a named list of degrees out as pitches you could actually sing.
 *
 * For the Sing Degree exercise, where a voice calls out degrees and the app
 * sings them back afterwards.
 *
 * Every degree has one pitch per key: the octave above the tonic, except the
 * degrees in DEGREES_BELOW_TONIC, which sit underneath it. So "1 5 6" rises
 * and "1 7" falls a semitone.
 *
 * This replaced placing each note nearest the one before it, which was the
 * wrong thing to measure from. Nearest-to-previous gave "1 5" as a fourth
 * down and "1 6" as a minor third down, and people sing both of those
 * upwards, because a degree is heard against the tonic rather than against
 * whatever was sung last. Anchoring to the tonic is also what the exercise is
 * for: the skill is how a degree feels against the tonic you are holding, and
 * a degree that is always in the same place is one fewer thing in the way of
 * that.
 *
 * It costs the octave variety that nearest-to-previous had. That is the point
 * rather than a side effect — the octave stops being a surprise to resolve
 * and becomes part of how the degree sounds.
 *
 * One exception: a degree repeated immediately jumps an octave rather than
 * sitting on the same pitch, which would be indistinguishable from one long
 * note. The note after it returns to the register.
 *
 * The degree is taken as given rather than derived back from the pitch, as
 * getNoteForDegree does: every pitch here is an exact octave of the degree
 * asked for, so there is nothing to derive, and the voice that called out "6"
 * can never be followed by a sung 5.
 */
export function generateSingableSequence(
  degrees: ScaleDegree[],
  key: MusicalKey,
  minMidi: number,
  maxMidi: number,
  spacingBeats: number = 2,
): NoteEvent[] {
  const inRange = (m: number) => m >= minMidi && m <= maxMidi;

  // Which octave of the tonic to build the register on: the one that fits the
  // whole register in the vocal range and sits most centrally in it. A range
  // too narrow to hold the register (13 semitones) has no such octave, and
  // each degree then falls back to its nearest octave that does fit.
  const tonicMidi = (() => {
    const root = ROOT_MIDI[key];
    const centre = (minMidi + maxMidi) / 2;
    const candidates: number[] = [];
    for (let m = root - 48; m <= root + 48; m += 12) candidates.push(m);

    const fits = candidates.filter(
      m => inRange(m + REGISTER_LOW_OFFSET) && inRange(m + REGISTER_HIGH_OFFSET),
    );
    const pool = fits.length ? fits : candidates;
    // Centre the register, not the tonic: the tonic sits near the bottom of it.
    const registerCentre = (REGISTER_LOW_OFFSET + REGISTER_HIGH_OFFSET) / 2;
    return pool.reduce((best, m) =>
      Math.abs(m + registerCentre - centre) < Math.abs(best + registerCentre - centre) ? m : best);
  })();

  /** Every octave of `degree` that fits the vocal range, low to high. */
  const octavesOf = (degree: ScaleDegree): number[] => {
    const base = ROOT_MIDI[key] + DEGREE_TO_SEMITONE[degree];
    const out: number[] = [];
    for (let m = base - 48; m <= base + 48; m += 12) if (inRange(m)) out.push(m);
    return out;
  };

  /** Where `degree` lives in the register, nudged into range if it must be. */
  const registerPitch = (degree: ScaleDegree): number | null => {
    const wanted = tonicMidi + DEGREE_TO_SEMITONE[degree]
      - (DEGREES_BELOW_TONIC.has(degree) ? 12 : 0);
    if (inRange(wanted)) return wanted;
    const options = octavesOf(degree);
    if (!options.length) return null;
    return options.reduce((best, m) =>
      Math.abs(m - wanted) < Math.abs(best - wanted) ? m : best);
  };

  const melody: NoteEvent[] = [];
  let previousMidi: number | null = null;
  let previousDegree: ScaleDegree | null = null;

  degrees.forEach((degree, i) => {
    const home = registerPitch(degree);
    let midi: number;

    if (home === null) {
      // No octave of this degree fits the range at all, so the pitch below is
      // a clamp and the degree label on it is a fiction. Callers filter the
      // pool with isDegreePlayableInRange precisely so this cannot happen;
      // say so rather than letting a wrong degree through quietly.
      console.warn(
        `generateSingableSequence: degree ${degree} has no octave in ${minMidi}-${maxMidi} ` +
        `for key ${key}. Filter the pool with isDegreePlayableInRange first.`,
      );
      midi = Math.max(minMidi, Math.min(maxMidi, tonicMidi + DEGREE_TO_SEMITONE[degree]));
    } else if (degree === previousDegree && previousMidi !== null) {
      // Repeated degree: move an octave so the repeat is audible. Up by
      // preference — "the same note higher" is the plainer gesture, and the
      // register sits low enough in the range that jumping down tends to
      // land on the bottom note and make the return to the register a wider
      // leap than the jump was. Down when there is no room above.
      const prev = previousMidi;
      const jump = [prev + 12, prev - 12].filter(inRange);
      midi = jump.length ? jump[0] : home;
    } else {
      midi = home;
    }

    melody.push({
      noteInfo: {
        degree,
        midi,
        frequency: 440 * Math.pow(2, (midi - 69) / 12),
        label: `${degree} (${midi})`,
      },
      startTime: i * spacingBeats,
      duration: spacingBeats,
    });
    previousMidi = midi;
    previousDegree = degree;
  });

  return melody;
}

/**
 * Generates a specific, pre-defined pattern (used for training levels/intros)
 */
export function generateFixedPattern(
  pattern: ScaleDegree[], 
  key: MusicalKey, 
  scaleType: ScaleType,
  minMidi?: number,
  maxMidi?: number
): NoteEvent[] {
    const melody: NoteEvent[] = [];
    let currentBeat = 0;
    let lastMidi: number | null = null;
    
    pattern.forEach(degree => {
        const duration = 2; 
        const event = createEvent(
          degree, 
          key, 
          scaleType, 
          currentBeat, 
          duration, 
          lastMidi,
          "normal",
          false,
          minMidi && maxMidi ? { minMidi, maxMidi } as MelodyConstraints : undefined
        );
        melody.push(event);
        currentBeat += duration;
        lastMidi = event.noteInfo.midi;
    });

    return melody;
}

/**
 * Helper to create the NoteEvent object with correct MIDI pitch
 * 
 * ENHANCED: Now properly uses minMidi/maxMidi from constraints when provided
 * This allows fretboard mode to work with its specific range while still
 * getting hybrid vocal/synth playback from the AudioEngine
 */
function createEvent(
  degree: ScaleDegree, 
  key: MusicalKey, 
  scale: ScaleType, 
  startTime: number, 
  duration: number,
  prevMidi: number | null,
  difficulty: MelodyDifficulty = "normal", 
  hasLeaped: boolean = false,
  constraints?: MelodyConstraints
): NoteEvent {
  // Pass the range limits into getNoteForDegree
  // For fretboard mode, these will be the fretboard-specific range
  // For other modes, these will be undefined and fall back to default vocal range
  const info = getNoteForDegree(
    key, 
    degree, 
    scale, 
    prevMidi, 
    difficulty, 
    hasLeaped,
    constraints?.minMidi,
    constraints?.maxMidi
  );
  
  return {
    noteInfo: info,
    startTime: startTime,
    duration: duration 
  };
}