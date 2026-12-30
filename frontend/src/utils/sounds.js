/**
 * Sound Manager for OTO DIAL
 * Creates WhatsApp-style ringtones and call sounds using Web Audio API
 */

class SoundManager {
  constructor() {
    this.audioContext = null;
    this.ringtoneOscillators = [];
    this.ringbackOscillators = [];
    this.endedOscillators = [];
    this.isPlayingRingtone = false;
    this.isPlayingRingback = false;
    this.ringtoneInterval = null;
    this.ringbackInterval = null;
    /** Debounce overlapping end tones (rapid SDK + UI cleanup). */
    this._endedPlayGuardUntil = 0;
  }

  getContext() {
    try {
      if (!this.audioContext || this.audioContext.state === 'closed') {
        this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      }
      // Resume if suspended (browser autoplay policy)
      if (this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch(() => {
          // Ignore resume errors - they're usually just autoplay policy issues
        });
      }
      return this.audioContext;
    } catch (err) {
      console.warn('Error getting audio context (non-critical):', err);
      // Return null if we can't create context
      return null;
    }
  }

  // WhatsApp-style incoming ringtone pattern
  // Plays a pleasant ascending melody that repeats
  playRingtoneNote(frequency, startTime, duration, volume = 0.4) {
    try {
      const ctx = this.getContext();
      if (!ctx) return; // Can't play without context
      
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, startTime);
      
      // Smooth envelope
      gainNode.gain.setValueAtTime(0, startTime);
      gainNode.gain.linearRampToValueAtTime(volume, startTime + 0.02);
      gainNode.gain.setValueAtTime(volume, startTime + duration - 0.05);
      gainNode.gain.linearRampToValueAtTime(0, startTime + duration);
      
      oscillator.start(startTime);
      oscillator.stop(startTime + duration);
      
      this.ringtoneOscillators.push(oscillator);
      
      oscillator.onended = () => {
        const idx = this.ringtoneOscillators.indexOf(oscillator);
        if (idx > -1) this.ringtoneOscillators.splice(idx, 1);
      };
    } catch (err) {
      console.warn('Error playing ringtone note (non-critical):', err);
    }
  }

  // WhatsApp incoming call melody
  playRingtonePattern() {
    const ctx = this.getContext();
    const now = ctx.currentTime;
    
    // WhatsApp-style melody: ascending notes with rhythm
    // Notes: E5, G5, A5, B5, C6 pattern
    const melody = [
      { freq: 659, time: 0, dur: 0.15 },      // E5
      { freq: 784, time: 0.18, dur: 0.15 },   // G5
      { freq: 880, time: 0.36, dur: 0.15 },   // A5
      { freq: 988, time: 0.54, dur: 0.2 },    // B5
      { freq: 1047, time: 0.8, dur: 0.25 },   // C6
      // Second phrase - slightly different
      { freq: 988, time: 1.2, dur: 0.15 },    // B5
      { freq: 880, time: 1.38, dur: 0.15 },   // A5
      { freq: 784, time: 1.56, dur: 0.2 },    // G5
      { freq: 880, time: 1.82, dur: 0.3 },    // A5
    ];

    melody.forEach(note => {
      this.playRingtoneNote(note.freq, now + note.time, note.dur);
    });
  }

  startRingtone() {
    try {
      if (this.isPlayingRingtone) return;
      this.isPlayingRingtone = true;
      
      // Play immediately
      this.playRingtonePattern();
      
      // Repeat every 2.5 seconds
      this.ringtoneInterval = setInterval(() => {
        try {
          if (this.isPlayingRingtone) {
            this.playRingtonePattern();
          }
        } catch (err) {
          console.warn('Error in ringtone interval (non-critical):', err);
        }
      }, 2500);
    } catch (err) {
      console.warn('Error starting ringtone (non-critical):', err);
      this.isPlayingRingtone = false;
    }
  }

  stopRingtone() {
    this.isPlayingRingtone = false;
    
    if (this.ringtoneInterval) {
      clearInterval(this.ringtoneInterval);
      this.ringtoneInterval = null;
    }
    
    // Stop all active oscillators
    this.ringtoneOscillators.forEach(osc => {
      try { osc.stop(); } catch (e) {}
    });
    this.ringtoneOscillators = [];
  }

  // Ringback tone (what caller hears while waiting)
  // Standard US ringback: dual tone 440Hz + 480Hz
  playRingbackTone() {
    try {
      const ctx = this.getContext();
      if (!ctx) return; // Can't play without context
      
      const now = ctx.currentTime;
      const duration = 2; // 2 seconds on
      
      [440, 480].forEach(freq => {
        try {
          const oscillator = ctx.createOscillator();
          const gainNode = ctx.createGain();
          
          oscillator.connect(gainNode);
          gainNode.connect(ctx.destination);
          
          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(freq, now);
          
          gainNode.gain.setValueAtTime(0.06, now);
          gainNode.gain.setValueAtTime(0.06, now + duration - 0.05);
          gainNode.gain.linearRampToValueAtTime(0, now + duration);
          
          oscillator.start(now);
          oscillator.stop(now + duration);
          
          this.ringbackOscillators.push(oscillator);
          
          oscillator.onended = () => {
            const idx = this.ringbackOscillators.indexOf(oscillator);
            if (idx > -1) this.ringbackOscillators.splice(idx, 1);
          };
        } catch (err) {
          console.warn('Error creating ringback oscillator (non-critical):', err);
        }
      });
    } catch (err) {
      console.warn('Error playing ringback tone (non-critical):', err);
    }
  }

  startRingback() {
    try {
      if (this.isPlayingRingback) return;
      this.isPlayingRingback = true;
      
      // Play immediately
      this.playRingbackTone();
      
      // US ringback pattern: 2s on, 4s off
      this.ringbackInterval = setInterval(() => {
        try {
          if (this.isPlayingRingback) {
            this.playRingbackTone();
          }
        } catch (err) {
          console.warn('Error in ringback interval (non-critical):', err);
        }
      }, 6000);
    } catch (err) {
      console.warn('Error starting ringback (non-critical):', err);
      this.isPlayingRingback = false;
    }
  }

  stopRingback() {
    this.isPlayingRingback = false;
    
    if (this.ringbackInterval) {
      clearInterval(this.ringbackInterval);
      this.ringbackInterval = null;
    }
    
    this.ringbackOscillators.forEach(osc => {
      try { osc.stop(); } catch (e) {}
    });
    this.ringbackOscillators = [];
  }

  // Call connected — single soft chime (telecom UX; keep ≤ 0.25 peak)
  playConnected() {
    try {
      const ctx = this.getContext();
      if (!ctx) return; // Can't play without context
      
      const now = ctx.currentTime;
      const peak = 0.1;

      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);

      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, now);

      gainNode.gain.setValueAtTime(0.0001, now);
      gainNode.gain.linearRampToValueAtTime(peak, now + 0.02);
      gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.14);

      oscillator.start(now);
      oscillator.stop(now + 0.15);
    } catch (err) {
      console.warn('Error playing connected sound (non-critical):', err);
    }
  }

  stopEndedTone() {
    this.endedOscillators.forEach((osc) => {
      try {
        osc.stop();
      } catch (e) {
        /* ignore */
      }
    });
    this.endedOscillators = [];
  }

  // Call ended — short, low, faded (peak ≤ 0.25; debounced)
  playEnded() {
    try {
      const wall = Date.now();
      if (wall < this._endedPlayGuardUntil) return;
      this._endedPlayGuardUntil = wall + 480;

      const ctx = this.getContext();
      if (!ctx) return;

      this.stopEndedTone();

      const now = ctx.currentTime;
      const peak = 0.12;
      const dur = 0.22;

      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);

      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(520, now);
      oscillator.frequency.exponentialRampToValueAtTime(330, now + dur);

      gainNode.gain.setValueAtTime(0.0001, now);
      gainNode.gain.linearRampToValueAtTime(peak, now + 0.035);
      gainNode.gain.linearRampToValueAtTime(0.0001, now + dur);

      oscillator.start(now);
      oscillator.stop(now + dur + 0.02);
      this.endedOscillators.push(oscillator);
      oscillator.onended = () => {
        const idx = this.endedOscillators.indexOf(oscillator);
        if (idx > -1) this.endedOscillators.splice(idx, 1);
      };
    } catch (err) {
      console.warn('Error playing ended sound (non-critical):', err);
    }
  }

  // Dialpad DTMF tones
  playDTMF(digit) {
    const dtmfFrequencies = {
      '1': [697, 1209], '2': [697, 1336], '3': [697, 1477],
      '4': [770, 1209], '5': [770, 1336], '6': [770, 1477],
      '7': [852, 1209], '8': [852, 1336], '9': [852, 1477],
      '*': [941, 1209], '0': [941, 1336], '#': [941, 1477]
    };

    const freqs = dtmfFrequencies[digit];
    if (!freqs) return;

    const ctx = this.getContext();
    const now = ctx.currentTime;
    const duration = 0.15;

    freqs.forEach(freq => {
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(freq, now);
      
      gainNode.gain.setValueAtTime(0.2, now);
      gainNode.gain.linearRampToValueAtTime(0, now + duration);
      
      oscillator.start(now);
      oscillator.stop(now + duration);
    });
  }

  // Call-waiting beep (two short low tones) heard over the current call.
  playCallWaiting() {
    try {
      const ctx = this.getContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      this.playRingtoneNote(440, now, 0.18, 0.25);
      this.playRingtoneNote(440, now + 0.32, 0.18, 0.25);
    } catch (err) {
      console.warn('Error playing call-waiting tone (non-critical):', err);
    }
  }

  // Stop all sounds
  stopAll() {
    this.stopRingtone();
    this.stopRingback();
    this.stopEndedTone();
  }
}

// Singleton instance
export const soundManager = new SoundManager();
export default soundManager;
