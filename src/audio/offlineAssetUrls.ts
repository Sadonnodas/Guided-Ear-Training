import { vocalSampleUrl } from './sampleUrls';

/**
 * Build the full list of audio asset URLs the app might fetch at runtime —
 * vocals, bass, piano, drum samples, drum loops, and tonic drones. Used by
 * the offline "Download for offline" flow to warm the SW's runtime cache.
 *
 * Naming conventions match the URLs the AudioEngine actually requests, so
 * each cached URL will be served verbatim when the matching note plays.
 */

// Vocal sample degrees. The URLs come from vocalSampleUrl so that this list
// and the AudioEngine's fetches cannot disagree about naming or versioning —
// they did, and '#4' silently 404'd for it.
const VOCAL_DEGREES_RAW = ['1', 'b2', '2', 'b3', '3', '4', '#4', '5', 'b6', '6', 'b7', '7'];
const VOCAL_MIDI_MIN = 43; // G2
const VOCAL_MIDI_MAX = 67; // G4

const BASS_MIDI_MIN = 23;
const BASS_MIDI_MAX = 67;

const PIANO_MIDI_MIN = 23;
const PIANO_MIDI_MAX = 80;

// File-name stems for each tonic in public/loops/drones/{key}_drone.mp3
const DRONE_KEY_NAMES = ['c', 'cs', 'd', 'ds', 'e', 'f', 'fs', 'g', 'gs', 'a', 'as', 'b'];

// Drum one-shot samples (public/samples/drums/*.mp3)
const DRUM_SAMPLES = [
  'clap', 'clave', 'crash', 'cymbal', 'floortom', 'hats_foot', 'hats_open',
  'hats_vinyl_edge', 'hihat', 'kick_goat', 'kick_soft', 'racktom', 'ride',
  'rimshot', 'shaker', 'snap', 'snare', 'stick', 'tambourine', 'triangle',
  'woodblock',
];

// Drum loop tracks (public/loops/drums/*.mp3)
const DRUM_LOOPS = ['groove_1_80bpm'];

/**
 * All audio URLs the app might play. Pass the same baseUrl the app uses
 * (typically `import.meta.env.BASE_URL`).
 */
export function getOfflineAudioUrls(baseUrl: string): string[] {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const urls: string[] = [];

  for (const deg of VOCAL_DEGREES_RAW) {
    for (let m = VOCAL_MIDI_MIN; m <= VOCAL_MIDI_MAX; m++) {
      urls.push(vocalSampleUrl(base, deg, m));
    }
  }
  for (let m = BASS_MIDI_MIN; m <= BASS_MIDI_MAX; m++) {
    urls.push(`${base}samples/bass/B_${m}.mp3`);
  }
  for (let m = PIANO_MIDI_MIN; m <= PIANO_MIDI_MAX; m++) {
    urls.push(`${base}samples/piano/P_${m}.mp3`);
  }
  // Spoken degree names for the Sing exercise.
  for (const degree of ['1', 'b2', '2', 'b3', '3', '4', 's4', '5', 'b6', '6', 'b7', '7']) {
    urls.push(`${base}samples/prompts/${degree}.mp3`);
  }
  // Guitar: <string>-<fret>, frets 0-12 on all six strings.
  for (let str = 1; str <= 6; str++) {
    for (let fret = 0; fret <= 12; fret++) {
      urls.push(`${base}samples/guitar/${str}-${fret}.mp3`);
    }
  }
  for (const drum of DRUM_SAMPLES) {
    urls.push(`${base}samples/drums/${drum}.mp3`);
  }
  for (const key of DRONE_KEY_NAMES) {
    urls.push(`${base}loops/drones/${key}_drone.mp3`);
  }
  for (const loop of DRUM_LOOPS) {
    urls.push(`${base}loops/drums/${loop}.mp3`);
  }

  return urls;
}
