/**
 * useSessionLogic — top-level orchestrator
 *
 * This file is intentionally thin. It owns:
 *   - all React state and refs
 *   - session lifecycle (start / pause / stop / tab-switch)
 *   - scale & degree handlers
 *   - the public API returned to the UI
 *
 * Heavy sub-concerns live in their own files:
 *   useGameLoop          — runCycle() for training / fretboard / random modes
 *   useProgressionsCycle — async progression scheduling (called by useGameLoop)
 *   sessionConstants     — KEYS, KEY_DISPLAY_MAP, TAB_DEFAULTS
 */

import * as Tone from "tone";
import { useState, useRef, useEffect, useCallback } from "react";
import { audioEngine } from "../audio/AudioEngine.ts";
import { initKeepAlive, updateMediaSessionState, startKeepAlive, rebuildKeepAlive } from "../audio/KeepAlive.ts";
import { withDeadline } from "../lib/withDeadline.ts";
import { isContextTicking } from "../audio/contextHealth.ts";
import { useAudioSetup } from "./useAudioSetup.ts";
import { useTrainingMode } from "./useTrainingMode.ts";
import { useMixerLogic } from "./useMixerLogic.ts";
import { useSessionSettings } from "./useSessionSettings.ts";
import { getAvailableDegrees } from "../audio/MusicTheory.ts";
import { useGameLoop } from "./useGameLoop.ts";
import { usePersistentState, asBool, asOneOf } from "./usePersistentState.ts";
import { KEYS, KEY_DISPLAY_MAP, TAB_DEFAULTS } from "./sessionConstants.ts";
import type { ChordProgression } from "../core/ChordProgressionGenerator.ts";
import type { MusicalKey, ScaleDegree, ScaleType } from "../types.ts";

const TABS = Object.keys(TAB_DEFAULTS);
const SCALE_TYPES: ScaleType[] = [
  "Major", "Minor", "PentatonicMajor", "PentatonicMinor", "Chromatic",
];

/**
 * A saved list of degrees is only usable if every entry still exists in the
 * scale we are restoring alongside it. One stranger rejects the whole list:
 * a partly-restored selection looks deliberate and would be practised as if
 * it were.
 */
function reviveDegrees(available: ScaleDegree[], allowEmpty: boolean) {
  return (raw: unknown): ScaleDegree[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    if (raw.length === 0) return allowEmpty ? [] : undefined;
    const kept = raw.filter(
      (d): d is ScaleDegree => typeof d === 'string' && available.includes(d as ScaleDegree),
    );
    return kept.length === raw.length ? kept : undefined;
  };
}

// The scale degree whose chord is diminished, by scale type.
const DIMINISHED_DEGREE: Partial<Record<ScaleType, ScaleDegree>> = {
  Major: "7",
  Minor: "2",
};

// Default enabled degrees for a scale + tab. In progressions mode the
// diminished chord starts disabled (grayed out in the visualizer) — the
// player taps it on, just like degrees in the melody tab.
function getDefaultEnabledDegrees(type: ScaleType, tab: string): ScaleDegree[] {
  const all = getAvailableDegrees(type);
  if (tab === 'progressions') {
    const dim = DIMINISHED_DEGREE[type];
    if (dim) return all.filter(d => d !== dim);
  }
  return all;
}

export function useSessionLogic() {
  // ── Sub-hooks ────────────────────────────────────────────────────────────────
  const mixer    = useMixerLogic();
  const settings = useSessionSettings();

  // ── Core session state ───────────────────────────────────────────────────────
  const [isPlaying,   setIsPlaying]   = useState(false);
  const [isPaused,    setIsPaused]    = useState(false);
  const [status,      setStatus]      = useState("Start Session");
  const [activeTab,   setActiveTab]   = usePersistentState("activeTab", "random", asOneOf(TABS));

  // Progressions visualizer state
  // Sing Degree hides the key until you have answered.
  const [tonicRevealed, setTonicRevealed] = useState(false);

  const [activeChordIndex, setActiveChordIndex] = useState<number | null>(null);
  const [activeRootMidi,   setActiveRootMidi]   = useState<number | null>(null);
  const currentProgression = useRef<ChordProgression | null>(null);

  // Audio init guard
  const hasInitializedAudio = useRef(false);

  // Per-tab settings cache (restores user choices on tab switch)
  // The tab we launched into keeps the flags the user actually left it with,
  // so leaving it and coming back does not hand back the factory defaults.
  const tabSettingsCache = useRef<Record<string, typeof TAB_DEFAULTS.random>>({
    random:    { ...TAB_DEFAULTS.random },
    training:  { ...TAB_DEFAULTS.training },
    fretboard: { ...TAB_DEFAULTS.fretboard },
    [activeTab]: {
      inverseMode:          settings.inverseMode,
      trainingWheels:       settings.trainingWheels,
      hideFretboardVisuals: settings.hideFretboardVisuals,
    },
  });

  // ── Music theory state ───────────────────────────────────────────────────────
  const [currentKey,     setCurrentKey]     = usePersistentState<MusicalKey>("currentKey", "C", asOneOf(KEYS));
  const [visualizerKey,  setVisualizerKey]  = useState<MusicalKey>(currentKey);
  const [scaleType,      setScaleType]      = usePersistentState<ScaleType>("scaleType", "Major", asOneOf(SCALE_TYPES));
  const [enabledDegrees, setEnabledDegrees] = usePersistentState<ScaleDegree[]>(
    "enabledDegrees",
    getDefaultEnabledDegrees(scaleType, activeTab),
    reviveDegrees(getAvailableDegrees(scaleType), false),
  );
  const [focusedDegrees, setFocusedDegrees] = usePersistentState<ScaleDegree[]>(
    "focusedDegrees", [], reviveDegrees(getAvailableDegrees(scaleType), true),
  );
  const [activeMidi,     setActiveMidi]     = useState<number | null>(null);

  // ── Visual / debug state ─────────────────────────────────────────────────────
  const [triggerPulse, setTriggerPulse] = useState(false);
  const [debugClick,   setDebugClick]   = usePersistentState("debugClick", false, asBool);
  const visualTimeoutRef = useRef<number>(0);

  // ── Logic refs (read by async callbacks without stale closures) ──────────────
  const isPlayingRef      = useRef(false);
  const questionCount     = useRef(0);
  const activeTabRef      = useRef(activeTab);
  const enabledDegreesRef = useRef(enabledDegrees);
  const focusedDegreesRef = useRef(focusedDegrees);
  const currentKeyRef     = useRef(currentKey);
  const scaleTypeRef      = useRef(scaleType);

  // ── Training refs ────────────────────────────────────────────────────────────
  const training               = useTrainingMode(scaleType);
  const lastPlayedStageIndex   = useRef<number>(-1);
  const hasPlayedScalePreview  = useRef(false);
  const hasPlayedIntroSequence = useRef(false);

  // ── Keep refs in sync with state ─────────────────────────────────────────────
  useEffect(() => { activeTabRef.current      = activeTab;      }, [activeTab]);
  useEffect(() => { enabledDegreesRef.current = enabledDegrees; }, [enabledDegrees]);
  useEffect(() => { focusedDegreesRef.current = focusedDegrees; }, [focusedDegrees]);
  useEffect(() => { currentKeyRef.current     = currentKey;     }, [currentKey]);
  useEffect(() => { scaleTypeRef.current      = scaleType;      }, [scaleType]);

  useEffect(() => {
    audioEngine.onStatusChange = (text) => setStatus(text);
    return () => { audioEngine.onStatusChange = null; };
  }, []);

  // Audio volume sync
  useAudioSetup({
    bpm: settings.bpm,
    volMaster: mixer.volMaster,     volGroove: mixer.volGroove,
    volVoice:  mixer.volVoice,      volMetronome: mixer.volMetronome,
    volDrone:  mixer.volDrone,
    debugClick,
    playbackSound: settings.playbackSound,
    keyAnchor: settings.keyAnchor,
    activeTab,
    setTriggerPulse, setActiveMidi, visualTimeoutRef,
  });

  // ── Game loop ────────────────────────────────────────────────────────────────
  const { runCycle } = useGameLoop({
    isPlayingRef, questionCount, activeTabRef,
    currentKeyRef, scaleTypeRef, enabledDegreesRef, focusedDegreesRef,
    lastPlayedStageIndex, hasPlayedScalePreview, hasPlayedIntroSequence,
    currentProgression,
    settings,
    training,
    setVisualizerKey, setActiveMidi, setStatus, setCurrentKey,
    setEnabledDegrees, setActiveChordIndex, setActiveRootMidi,
    setTonicRevealed,
  });

  // ── MediaSession / KeepAlive ─────────────────────────────────────────────────
  /** Is there a working audio context, or one that only claims to be? */
  const audioIsAlive = () =>
    isContextTicking(Tone.getContext().rawContext as AudioContext);

  /**
   * Throw the audio away and build it again. Returns whether that produced
   * something that actually plays.
   */
  const rebuildAudio = async (): Promise<boolean> => {
    setStatus("Restarting audio...");
    try {
      await withDeadline(audioEngine.rebuildContext({
        groove: mixer.volGroove, voice: mixer.volVoice,
        click:  mixer.volMetronome, master: mixer.volMaster, drone: mixer.volDrone,
      }), 8000, 'rebuildContext');
    } catch (e) {
      console.warn('Rebuilding the audio context failed.', e);
      return false;
    }
    hasInitializedAudio.current = true;
    rebuildKeepAlive();
    try {
      await withDeadline(startKeepAlive(), 3000, 'startKeepAlive after rebuild');
    } catch {
      // Background playback may be weaker; sound itself does not need it.
    }
    return audioIsAlive();
  };

  const resumeFromMediaSession = useCallback(async () => {
    if (!isPaused) return;
    setIsPlaying(true);
    setIsPaused(false);
    isPlayingRef.current = true;
    updateMediaSessionState(true);

    if (await audioIsAlive()) {
      audioEngine.resumePlayback();
      return;
    }
    // A call left the context dead. Resuming onto it would look exactly like
    // playing and make no sound, which is what used to happen.
    if (await rebuildAudio()) {
      audioEngine.softReset();
      runCycle(currentKeyRef.current, true);
    } else {
      pauseSession();
      setStatus("Audio stopped — press play");
    }
  }, [isPaused]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    initKeepAlive({
      onPlay:  () => resumeFromMediaSession(),
      onPause: () => pauseSession(),
      onNext:  () => { if (isPlayingRef.current) runCycle(currentKeyRef.current, false); },
      onAudioInterrupted: () => { if (isPlayingRef.current) pauseSession(); },
      onAudioRecovered: async () => {
        // The audio came back on its own after an interruption or a route
        // change. Transport time drifted while it was gone, so the cycle is
        // restarted from scratch rather than resumed mid-melody.
        if (!isPlayingRef.current) return;

        if (!(await audioIsAlive())) {
          // Back in name only — the context says 'running' and plays
          // silence. Rebuilding wants a gesture to be dependable, and there
          // is none here, so say so rather than mime playing. The lock
          // screen now reads paused, so the car's play button comes back
          // through resumeFromMediaSession, which does rebuild.
          pauseSession();
          setStatus("Audio interrupted — press play");
          return;
        }

        audioEngine.softReset();
        runCycle(currentKeyRef.current, true);
      },
    });
  }, [resumeFromMediaSession]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Tab switching ────────────────────────────────────────────────────────────
  const stopWithFade = (): Promise<void> =>
    new Promise((resolve) => {
      audioEngine.setMasterVol(0);
      setTimeout(() => {
        setIsPlaying(false);
        setIsPaused(false);
        isPlayingRef.current = false;
        audioEngine.stopAndKillBridge();
        updateMediaSessionState(false);
        training.pauseTrainingTimer();
        audioEngine.setMasterVol(mixer.volMaster);
        resolve();
      }, 200);
    });

  const handleTabChange = async (newTab: string) => {
    if (newTab === activeTab) return;

    tabSettingsCache.current[activeTab] = {
      inverseMode:          settings.inverseMode,
      trainingWheels:       settings.trainingWheels,
      hideFretboardVisuals: settings.hideFretboardVisuals,
    };

    if (isPlaying || isPaused) await stopWithFade();

    setActiveTab(newTab);

    const cached = tabSettingsCache.current[newTab] || TAB_DEFAULTS[newTab];

    if (newTab === 'fretboard') {
      const pentatonicType = (scaleType === 'Minor' || scaleType === 'PentatonicMinor')
        ? 'PentatonicMinor' : 'PentatonicMajor';
      handleScaleChange(pentatonicType);
    } else {
      settings.setInverseMode(cached.inverseMode);
      settings.setTrainingWheels(cached.trainingWheels);
      settings.setHideFretboardVisuals(cached.hideFretboardVisuals);
    }

    // Reset degree selection to the per-tab default (progressions hides the
    // diminished chord by default; random enables every degree).
    if (newTab === 'progressions' || newTab === 'random') {
      const defaults = getDefaultEnabledDegrees(scaleType, newTab);
      setEnabledDegrees(defaults);
      enabledDegreesRef.current = defaults;
      setFocusedDegrees([]);
      focusedDegreesRef.current = [];
    }

    if (newTab === 'training') {
      training.resetTraining();
      lastPlayedStageIndex.current   = -1;
      hasPlayedScalePreview.current  = false;
      hasPlayedIntroSequence.current = false;
    }

    setStatus("Start Session");
    setActiveMidi(null);
  };

  /**
   * Echo, Identify and Sing Degree are three exercises on the same
   * material, and they used to be reached in three different ways: a tab for
   * one, an unlabelled toggle for another. This is the one place that picks
   * between them.
   */
  const exercise: 'echo' | 'identify' | 'singDegree' =
    activeTab === 'tonic' ? 'singDegree' : (settings.inverseMode ? 'identify' : 'echo');

  const setExercise = async (next: 'echo' | 'identify' | 'singDegree') => {
    const tab = next === 'singDegree' ? 'tonic' : 'random';
    // Awaited: the tab change restores that tab's remembered flags, including
    // inverse, so setting it first would be undone a moment later.
    if (tab !== activeTab) await handleTabChange(tab);
    if (next !== 'singDegree') settings.setInverseMode(next === 'identify');
  };

  // ── Scale & degree handlers ──────────────────────────────────────────────────
  const handleScaleChange = (type: ScaleType) => {
    // Compute relative key: Major↔Minor shifts root by 3 semitones
    const isFromMinor = scaleType === 'Minor' || scaleType === 'PentatonicMinor';
    const isToMinor   = type     === 'Minor' || type     === 'PentatonicMinor';
    let newKey = currentKey;
    if (isFromMinor !== isToMinor) {
      const idx = KEYS.indexOf(currentKey);
      // Major→Minor: relative minor is 3 semitones down (+9 mod 12 ≡ -3)
      // Minor→Major: relative major is 3 semitones up
      newKey = isToMinor ? KEYS[(idx + 9) % 12] : KEYS[(idx + 3) % 12];
    }

    setScaleType(type);
    const defaults = getDefaultEnabledDegrees(type, activeTab);
    setEnabledDegrees(defaults);
    enabledDegreesRef.current = defaults;
    setFocusedDegrees([]);
    focusedDegreesRef.current = [];
    training.resetTraining();

    if (newKey !== currentKey) {
      setCurrentKey(newKey);
      currentKeyRef.current = newKey;
      setVisualizerKey(newKey);
      setStatus(`Key: ${KEY_DISPLAY_MAP[newKey]}`);
      if (!isPlaying && hasInitializedAudio.current) {
        audioEngine.loadBackingTracks(newKey, "");
      }
    }

    if (isPlaying) {
      stopSession();
    }
  };

  const toggleDegree = (d: ScaleDegree) => {
    // 'tonic' too: which degrees are lit is the pool it asks you to sing.
    if (activeTab !== 'random' && activeTab !== 'progressions' && activeTab !== 'tonic') return;
    if (enabledDegrees.includes(d)) {
      if (enabledDegrees.length > 1) {
        setEnabledDegrees(prev => prev.filter(x => x !== d));
        setFocusedDegrees(prev => prev.filter(x => x !== d));
        setStatus(`${d} Disabled`);
      }
    } else {
      setEnabledDegrees(prev => [...prev, d]);
      setStatus(`${d} Enabled`);
    }
  };

  const toggleFocus = (d: ScaleDegree) => {
    // 'tonic' too: which degrees are lit is the pool it asks you to sing.
    if (activeTab !== 'random' && activeTab !== 'progressions' && activeTab !== 'tonic') return;
    if (focusedDegrees.includes(d)) {
      setFocusedDegrees(prev => prev.filter(x => x !== d));
      setStatus(`Removed focus: ${d}`);
    } else {
      if (!enabledDegrees.includes(d)) setEnabledDegrees(prev => [...prev, d]);
      setFocusedDegrees(prev => {
        const next = [...prev, d];
        if (next.length > 2) next.shift();
        setStatus(`Focus on ${next.join(" & ")}`);
        return next;
      });
    }
  };

  const setKeyManually = async (k: MusicalKey) => {
    setCurrentKey(k);
    if (isPlaying) {
      setStatus(`Changing to ${KEY_DISPLAY_MAP[k]} next...`);
    } else {
      setVisualizerKey(k);
      setStatus(`Key: ${KEY_DISPLAY_MAP[k]}`);
      if (hasInitializedAudio.current) await audioEngine.loadBackingTracks(k, "");
    }
  };

  const handleLevelChange = (newLevelId: number) => {
    training.setActiveLevelId(newLevelId);
    lastPlayedStageIndex.current   = -1;
    hasPlayedScalePreview.current  = false;
    hasPlayedIntroSequence.current = false;
    if (isPlaying) {
      audioEngine.softReset();
      training.resetTraining();
      training.startTrainingTimer();
      runCycle(currentKey, true);
    }
  };

  // ── Session controls ─────────────────────────────────────────────────────────
  const stopSession = () => {
    setIsPlaying(false);
    setIsPaused(false);
    isPlayingRef.current = false;
    audioEngine.stopAndKillBridge();
    updateMediaSessionState(false);
    training.pauseTrainingTimer();
    setStatus("Stopped");
    setActiveMidi(null);
  };

  const pauseSession = () => {
    setIsPlaying(false);
    setIsPaused(true);
    isPlayingRef.current = false;
    audioEngine.pausePlayback();
    setStatus("Paused");
    updateMediaSessionState(false);
  };

  const startSession = async () => {
    if (isPaused) {
      if (await audioIsAlive()) {
        setIsPlaying(true);
        setIsPaused(false);
        isPlayingRef.current = true;
        setStatus("Resuming...");
        updateMediaSessionState(true);
        audioEngine.resumePlayback();
        return;
      }
      // Dead context: resuming onto it plays nothing. Fall through to the
      // full start below, which rebuilds.
      setIsPaused(false);
    }
    if (isPlaying) { pauseSession(); return; }

    const vols = {
      groove: mixer.volGroove, voice: mixer.volVoice,
      click:  mixer.volMetronome, master: mixer.volMaster, drone: mixer.volDrone,
    };

    try {
      setStatus("Initializing...");
      setIsPlaying(true);
      isPlayingRef.current = true;

      // Every step here is deadlined. On iOS these calls hang rather than
      // fail once an audio route change (leaving the car, unplugging
      // headphones) has wedged the audio context, and an await with no
      // deadline is why the app used to sit on "Initializing..." until it
      // was force-quit.
      let audioIsUsable = true;
      try {
        await withDeadline(Tone.start(), 3000, 'Tone.start');
        await withDeadline(startKeepAlive(), 3000, 'startKeepAlive');
        audioIsUsable = await audioIsAlive();
      } catch (stall) {
        console.warn('Audio would not start; rebuilding the context.', stall);
        audioIsUsable = false;
      }

      if (!audioIsUsable) {
        // A wedged context cannot be revived, only replaced — the thing
        // force-quitting the app used to do.
        await rebuildAudio();
      }

      if (!hasInitializedAudio.current) {
        await audioEngine.init(vols);
        hasInitializedAudio.current = true;
      }

      Tone.getTransport().stop();
      Tone.getTransport().cancel();
      Tone.getTransport().position = 0;
      if (!isPlayingRef.current) return;

      setVisualizerKey(currentKey);
      // Bounded for the same reason: decoding runs on the audio context, so
      // a bad one takes this down with it.
      await audioEngine.loadBackingTracksWithin(currentKey, 5000);
      audioEngine.setBpm(settings.bpm);
      audioEngine.setDrumPattern(settings.currentPattern);
      audioEngine.setReverbAmt(mixer.volReverb);
      audioEngine.setFretboardMode(activeTab === 'fretboard');

      if (activeTab === 'training') training.startTrainingTimer();

      updateMediaSessionState(true);
      runCycle(currentKey, true);

    } catch (e) {
      console.error("startSession error:", e);
      setStatus("Error - Tap to retry");
      stopSession();
    }
  };

  // ── Public API ───────────────────────────────────────────────────────────────
  return {
    activeTab,   setActiveTab: handleTabChange,
    isPlaying,   isPaused,
    currentKey,  visualizerKey,
    status,
    activeMidi,
    enabledDegrees, toggleDegree,  setEnabledDegrees,
    focusedDegrees, toggleFocus,   setFocusedDegrees,
    triggerPulse,
    debugClick, setDebugClick,
    activeChordIndex, activeRootMidi, currentProgression,
    tonicRevealed, exercise, setExercise,

    ...mixer,
    ...settings,

    startSession, stopSession, setKeyManually,
    training, handleLevelChange,
    scaleType, handleScaleChange,
  };
}