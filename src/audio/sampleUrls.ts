/**
 * URLs for the sung degree samples.
 *
 * One place, used by both the AudioEngine (which fetches them) and
 * offlineAssetUrls (which warms the service worker's cache with them). They
 * were built independently before, from the same convention written out twice,
 * and drifted: the '#4' samples sat on disk as `#4/#4_60.mp3` while both
 * builders asked for `s4/s4_60.mp3`, so every one of them 404'd and silently
 * fell back to the synth. The catch around the fetch does not warn, by design,
 * because notes outside the vocal range are expected to fail — so nothing ever
 * said so.
 */

/**
 * '#' starts the fragment in a URL and never reaches the server, so the sharp
 * degree is spelled 's4' in file names. The files on disk are named to match.
 */
export const safeDegreeName = (degree: string): string => degree.replace('#', 's');

/**
 * Cache-busting version per degree, for when a sample's audio changes.
 *
 * The service worker caches every mp3 CacheFirst for a year, keyed by the
 * full URL. New bytes under an old file name would therefore never reach
 * anyone who already has the app installed — they would keep playing the
 * samples they cached months ago. Bumping a degree's number here changes its
 * URL, so the new file is fetched once and the stale entry ages out.
 *
 * Empty, and should stay that way while the sung samples are the originals.
 * An entry was briefly added for b2/b3/b6/b7 when their "flat" syllable was
 * shortened; that change was reverted for sounding rushed, and since it never
 * shipped there is nothing cached anywhere to bust. '#4' needs no entry
 * either: its URL has never successfully resolved, so nothing was ever cached
 * under it.
 */
const VOCAL_SAMPLE_VERSION: Readonly<Record<string, number>> = {};

/** The URL of one sung degree at one pitch. `base` is the app's BASE_URL. */
export function vocalSampleUrl(base: string, degree: string, midi: number): string {
  const safe = safeDegreeName(degree);
  const version = VOCAL_SAMPLE_VERSION[degree];
  const query = version ? `?v=${version}` : '';
  return `${base}samples/${safe}/${safe}_${midi}.mp3${query}`;
}
