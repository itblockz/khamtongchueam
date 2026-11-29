// Short sounds for the judge: time is up, and someone was put out by a repeated syllable.
// Each can be switched on or off. Browsers (iOS above all) only let a page play sound
// after the user has touched it, so the audio is unlocked on the first touch.

/** The sounds the judge can switch on and off. */
export const SOUNDS = [
  { id: 'timeUp', label: 'เสียงหมดเวลา' },
  { id: 'elimination', label: 'เสียงตกรอบอัตโนมัติ (พยางค์ซ้ำ)' },
] as const

export type SoundId = (typeof SOUNDS)[number]['id']

// before there was one switch for all sounds: 'off' there means every sound stays off
const LEGACY_KEY = 'khamtongchueam-judge-sound'
const keyOf = (id: SoundId) => `${LEGACY_KEY}-${id}`

let context: AudioContext | null = null

function audio(): AudioContext | null {
  if (context) return context
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  try {
    context = new Ctor()
  } catch {
    return null
  }
  return context
}

/** Call from a touch or click: creates and resumes the audio so later beeps play. */
export function unlockAudio() {
  const ctx = audio()
  if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
}

export function soundEnabled(id: SoundId): boolean {
  try {
    const own = localStorage.getItem(keyOf(id))
    if (own) return own !== 'off'
    return localStorage.getItem(LEGACY_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setSoundEnabled(id: SoundId, on: boolean) {
  try {
    localStorage.setItem(keyOf(id), on ? 'on' : 'off')
  } catch {
    /* blocked: the choice just will not survive a reload */
  }
}

/** Time is up: one beep and a buzz where the phone supports it (if this sound is on, or `force`d to try it). */
export function timeUp(force = false) {
  if (!force && !soundEnabled('timeUp')) return
  navigator.vibrate?.(300)
  const ctx = audio()
  if (!ctx) return
  try {
    const start = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'square'
    osc.frequency.value = 880
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(0.3, start + 0.02)
    gain.gain.setValueAtTime(0.3, start + 0.4)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5)
    osc.connect(gain).connect(ctx.destination)
    osc.start(start)
    osc.stop(start + 0.5)
  } catch {
    /* no sound: the screen still shows the time is up */
  }
}

/**
 * A word was sent and a repeated syllable put its speaker out: two quick high beeps
 * and a matching buzz, an alert that cannot be mistaken for the one long time-up beep,
 * so the judge notices even while typing the next word.
 */
export function eliminated(force = false) {
  if (!force && !soundEnabled('elimination')) return
  navigator.vibrate?.([120, 80, 120])
  const ctx = audio()
  if (!ctx) return
  try {
    const start = ctx.currentTime
    for (let i = 0; i < 2; i++) {
      const at = start + i * 0.2
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'square'
      osc.frequency.value = 988
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.3, at + 0.02)
      gain.gain.setValueAtTime(0.3, at + 0.06)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.12)
      osc.connect(gain).connect(ctx.destination)
      osc.start(at)
      osc.stop(at + 0.12)
    }
  } catch {
    /* no sound: the red notice still shows who is out */
  }
}

/** Play a sound for the judge to try, whether or not it is switched on. */
export function trySound(id: SoundId) {
  unlockAudio()
  if (id === 'timeUp') timeUp(true)
  else eliminated(true)
}
